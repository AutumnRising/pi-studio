import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute } from 'node:path'
import type { LocalServiceConfig, LocalServiceStatus, LocalServiceState } from '@shared/types'
import { getLocalConfig, probeProvider, readProviderEntry } from './modelConfig'

interface TrackedService {
  child: ChildProcess
  pid: number
  startedAt: number
  /** 实际执行的完整命令行，用于界面上展示「启动输出」 */
  command: string
  log: string[]
  stopping: boolean
}

const services = new Map<string, TrackedService>()
/** 同一 provider 正在进行的启动任务：并发调用合并为一次，避免拉起多份进程树 */
const startInFlight = new Map<string, Promise<LocalServiceStatus>>()
const starting = new Set<string>()
const activeProviders = new Set<string>()
const lastAutoStart = new Map<string, number>()
/** 最近一次手动停止的时间：启动流程发现它晚于本次请求时放弃启动，避免停止后被慢探测拖起的进程漏网 */
const lastStopAt = new Map<string, number>()
const lastStatus = new Map<string, LocalServiceStatus>()

type StatusSink = (status: LocalServiceStatus) => void
let statusSink: StatusSink | null = null
let monitor: NodeJS.Timeout | null = null

export function setLocalStatusSink(sink: StatusSink): void {
  statusSink = sink
}

function emit(status: LocalServiceStatus): void {
  lastStatus.set(status.providerId, status)
  statusSink?.(status)
}

function appendLog(service: TrackedService, chunk: Buffer | string): void {
  const text = String(chunk)
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue
    service.log.push(line.slice(0, 500))
    if (service.log.length > 200) service.log.splice(0, service.log.length - 200)
  }
}

function tailLog(service: TrackedService | undefined): string | undefined {
  if (!service || service.log.length === 0) return undefined
  return service.log.slice(-80).join('\n')
}

/** 界面上展示的完整命令行：Windows 下实际的入口是隐藏的 cmd.exe */
function describeCommand(command: string): string {
  return process.platform === 'win32' ? `cmd.exe /d /s /c ${command}` : command
}

// 输出较多时按 500ms 合并推送，既能让界面实时滚动，又不会把 IPC 打满
let logTimer: NodeJS.Timeout | null = null
const pendingLog = new Set<string>()

function scheduleLogEmit(providerId: string): void {
  pendingLog.add(providerId)
  if (logTimer) return
  logTimer = setTimeout(() => {
    logTimer = null
    const ids = [...pendingLog]
    pendingLog.clear()
    for (const id of ids) {
      const service = services.get(id)
      if (!service) continue
      emit(statusFor(id, lastStatus.get(id)?.online ?? false))
    }
  }, 500)
  logTimer.unref?.()
}

/**
 * 以无窗口方式执行启动命令。
 * Windows 下显式走 cmd.exe /d /s /c（配 windowsHide），避免 shell:true 偶尔弹出控制台窗口；
 * 由 .bat 再拉起的子进程会继承这个隐藏控制台，不会额外开窗。
 */
function spawnHidden(command: string, cwd: string): ChildProcess {
  const common = {
    cwd,
    env: { ...process.env },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'] as ('ignore' | 'pipe')[]
  }
  if (process.platform === 'win32') {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
      ...common,
      windowsVerbatimArguments: true
    })
  }
  return spawn(command, {
    ...common,
    shell: true,
    detached: true
  })
}

/**
 * 把用户填写的启动脚本/命令转成可直接交给 shell 的命令行。
 * - 存在的 .ps1 用 powershell 执行（cmd 不能直接跑 PowerShell 脚本）
 * - 存在的 .sh 用 bash 执行
 * - 其余存在的文件加引号，避免路径中的空格被拆开
 * - 脚本路径带参数（如 `start.bat --port 8080`）时只引用路径部分
 * - 既不是文件也不是脚本路径时按命令行原样执行，支持 `llama-server -m ...`
 */
function buildCommand(script: string): string {
  const raw = script.trim()
  const match = raw.match(/^"([^"]+)"\s*(.*)$/u) ?? raw.match(/^(\S+)\s*(.*)$/u)
  const head = match?.[1] ?? raw
  const rest = match?.[2]?.trim() ?? ''
  const suffix = rest ? ` ${rest}` : ''
  if (existsSync(head)) {
    const ext = extname(head).toLowerCase()
    if (ext === '.ps1') return `powershell -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${head}"${suffix}`
    if (ext === '.sh') return `bash "${head}"${suffix}`
    return `"${head}"${suffix}`
  }
  const looksLikeScriptPath = /\.(bat|cmd|ps1|sh|exe)$/iu.test(head) && (isAbsolute(head) || /[\\/]/u.test(head) || /^[A-Za-z]:/u.test(head))
  if (looksLikeScriptPath) {
    throw new Error(`启动脚本不存在：${head}`)
  }
  return raw
}

function statusFor(providerId: string, online: boolean, error?: string): LocalServiceStatus {
  const service = services.get(providerId)
  const running = Boolean(service && service.child.exitCode === null && !service.stopping)
  let state: LocalServiceState = 'stopped'
  if (starting.has(providerId)) state = 'starting'
  else if (running) state = online ? 'online' : 'starting'
  else if (online) state = 'online'
  else if (error) state = 'error'
  return {
    providerId,
    state,
    running,
    online,
    pid: running ? service?.pid : undefined,
    startedAt: running ? service?.startedAt : undefined,
    checkedAt: Date.now(),
    command: service?.command,
    log: tailLog(service),
    error
  }
}

export async function getLocalStatus(providerId: string): Promise<LocalServiceStatus> {
  const probe = await probeProvider(providerId, 3_000)
  const service = services.get(providerId)
  const running = Boolean(service && service.child.exitCode === null && !service.stopping)
  // 进程已经退出且服务不可达时清理记录，避免状态一直停在 starting
  if (!running && service && !probe.ok) services.delete(providerId)
  const error = !probe.ok && running && Date.now() - (service?.startedAt ?? 0) > 120_000 ? '服务进程在运行，但健康检查持续失败' : undefined
  const status = statusFor(providerId, probe.ok, error)
  // 服务停止后进程记录会被清理，但保留上一次的命令与输出，便于对照启动过程
  const previous = lastStatus.get(providerId)
  if (!status.command && previous?.command) status.command = previous.command
  if (!status.log && previous?.log) status.log = previous.log
  lastStatus.set(providerId, status)
  return status
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 结束一个进程及其整棵子进程树 */
async function killTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL')
      return
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }
    return
  }
  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    killer.on('exit', done)
    killer.on('error', done)
    setTimeout(done, 8_000)
  })
}

/** 从 provider 的 Base URL 推断端口；只有本机地址才参与按端口回收进程 */
async function providerPort(providerId: string): Promise<number | undefined> {
  const entry = await readProviderEntry(providerId)
  const baseUrl = entry?.baseUrl?.trim()
  if (!baseUrl) return undefined
  try {
    const url = new URL(baseUrl)
    const host = url.hostname.replace(/^\[|\]$/gu, '')
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0'
    if (!loopback) return undefined
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined
  } catch {
    return undefined
  }
}

/** 找出监听指定端口的进程（netstat 的状态列不随系统语言变化，解析比 PowerShell 快） */
async function listeningPids(port: number | undefined): Promise<number[]> {
  if (!port || process.platform !== 'win32') return []
  const output = await new Promise<string>((resolve) => {
    execFile(
      'netstat',
      ['-ano', '-p', 'TCP'],
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        // 命令失败时用已拿到的部分输出，避免误判为「端口已释放」
        resolve(error && !stdout ? '' : String(stdout))
      }
    )
  })
  const pids = new Set<number>()
  for (const line of output.split(/\r?\n/u)) {
    const cols = line.trim().split(/\s+/u)
    if (cols.length < 5 || !/^TCP$/iu.test(cols[0]) || !/LISTENING/iu.test(cols[3])) continue
    if (!cols[1].endsWith(`:${port}`)) continue
    const pid = Number(cols[4])
    if (Number.isInteger(pid) && pid > 0) pids.add(pid)
  }
  return [...pids]
}

/**
 * 结束后台服务：
 * 1. 先按记录的启动进程结束整棵进程树；
 * 2. 再按端口找监听进程补杀（进程被 .bat 的 start 或守护逻辑重新挂父时，记录的树可能已断开）；
 * 3. 轮询端口确认释放，仍有守护进程拉起时再补杀两轮。
 */
async function terminateService(providerId: string, tracked: TrackedService | undefined): Promise<boolean> {
  const port = await providerPort(providerId)
  const targets = new Set<number>()
  // 只结束仍在运行的启动进程；进程早已退出时 PID 可能已被系统复用
  if (tracked && tracked.child.exitCode === null) targets.add(tracked.pid)
  for (const pid of await listeningPids(port)) targets.add(pid)
  for (const pid of targets) await killTree(pid)

  const rounds = port ? 3 : 1
  for (let round = 0; round < rounds; round += 1) {
    await sleep(350)
    const remaining = await listeningPids(port)
    if (remaining.length === 0) return true
    for (const pid of remaining) await killTree(pid)
  }
  return (await listeningPids(port)).length === 0
}

async function runStopScript(providerId: string, cfg: LocalServiceConfig): Promise<void> {
  const stopScript = cfg.stopScript?.trim()
  if (!stopScript) return
  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    try {
      const child = spawnHidden(buildCommand(stopScript), cfg.cwd && existsSync(cfg.cwd) ? cfg.cwd : homedir())
      child.on('exit', done)
      child.on('error', done)
      setTimeout(done, 10_000)
    } catch {
      done()
    }
  })
}

/** 启动本地模型服务：执行脚本 → 轮询健康检查 → 返回最终状态 */
export function startLocalService(providerId: string): Promise<LocalServiceStatus> {
  const pending = startInFlight.get(providerId)
  if (pending) return pending
  const task = startLocalServiceInner(providerId).finally(() => {
    startInFlight.delete(providerId)
  })
  startInFlight.set(providerId, task)
  return task
}

async function startLocalServiceInner(providerId: string): Promise<LocalServiceStatus> {
  const requestedAt = Date.now()
  const cfg = await getLocalConfig(providerId)
  if (!cfg) {
    return {
      providerId,
      state: 'error',
      running: false,
      online: false,
      checkedAt: Date.now(),
      error: '该 Provider 没有配置本地服务启动脚本'
    }
  }
  activeProviders.add(providerId)
  ensureMonitor()

  const existing = services.get(providerId)
  if (existing && existing.child.exitCode === null) {
    const status = await getLocalStatus(providerId)
    if (status.online) return status
  }

  const probe = await probeProvider(providerId, 2_500)
  if (probe.ok) {
    const status = statusFor(providerId, true)
    emit(status)
    return status
  }

  // 健康探测期间用户已经点了停止：不要继续拉起
  if ((lastStopAt.get(providerId) ?? 0) > requestedAt) {
    activeProviders.delete(providerId)
    return lastStatus.get(providerId) ?? statusFor(providerId, false)
  }

  let command: string
  try {
    command = buildCommand(cfg.script)
  } catch (error) {
    const status = statusFor(providerId, false, error instanceof Error ? error.message : String(error))
    emit(status)
    return status
  }

  starting.add(providerId)
  emit(statusFor(providerId, false))

  const cwd = cfg.cwd && existsSync(cfg.cwd) ? cfg.cwd : homedir()
  let child: ChildProcess
  try {
    child = spawnHidden(command, cwd)
  } catch (error) {
    starting.delete(providerId)
    const status = statusFor(providerId, false, `无法执行启动脚本：${error instanceof Error ? error.message : String(error)}`)
    emit(status)
    return status
  }

  if (!child.pid) {
    starting.delete(providerId)
    const status = statusFor(providerId, false, '启动脚本没有产生进程')
    emit(status)
    return status
  }

  const service: TrackedService = {
    child,
    pid: child.pid,
    startedAt: Date.now(),
    command: describeCommand(command),
    log: [],
    stopping: false
  }
  services.set(providerId, service)
  // 先推一次，让界面立刻显示实际执行的命令行
  emit(statusFor(providerId, false))
  let spawnError: string | null = null
  child.stdout?.on('data', (chunk: Buffer) => {
    appendLog(service, chunk)
    scheduleLogEmit(providerId)
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    appendLog(service, chunk)
    scheduleLogEmit(providerId)
  })
  child.on('error', (error) => {
    spawnError = error.message
    appendLog(service, `[spawn error] ${error.message}`)
    emit(statusFor(providerId, false, `无法执行启动命令：${error.message}`))
  })
  child.on('exit', (code, signal) => {
    appendLog(service, `[exit] code=${code ?? 'null'} signal=${signal ?? 'null'}`)
    if (services.get(providerId) === service) emit(statusFor(providerId, false))
  })

  const timeout = Math.min(Math.max(cfg.readyTimeout || 60_000, 3_000), 600_000)
  const deadline = Date.now() + timeout
  let online = false
  while (Date.now() < deadline) {
    if (spawnError || child.exitCode !== null) break
    await new Promise((resolve) => setTimeout(resolve, 900))
    const check = await probeProvider(providerId, 2_500)
    if (check.ok) {
      online = true
      break
    }
  }

  starting.delete(providerId)
  // 启动过程中被手动停止：保留「已停止」状态，不要让过期的错误状态覆盖它
  if (services.get(providerId) !== service) {
    return lastStatus.get(providerId) ?? statusFor(providerId, false)
  }
  const error = online
    ? undefined
    : spawnError
      ? `无法执行启动命令：${spawnError}`
      : child.exitCode !== null
        ? `启动脚本已退出（code ${child.exitCode}），请检查命令与输出`
        : `等待 ${Math.round(timeout / 1000)} 秒后服务仍未就绪`
  const status: LocalServiceStatus = {
    providerId,
    state: online ? 'online' : 'error',
    running: child.exitCode === null,
    online,
    pid: child.pid,
    startedAt: service.startedAt,
    checkedAt: Date.now(),
    command: service.command,
    log: tailLog(service),
    error
  }
  emit(status)
  return status
}

/**
 * 停止本地模型服务：先执行停止脚本，再结束启动进程树与端口上的监听进程，
 * 最后按健康检查回报真实状态（不再无条件报告「已停止」）。
 */
export async function stopLocalService(
  providerId: string,
  options?: { verify?: boolean }
): Promise<LocalServiceStatus> {
  const cfg = await getLocalConfig(providerId)
  lastStopAt.set(providerId, Date.now())
  activeProviders.delete(providerId)
  const service = services.get(providerId)
  if (service) service.stopping = true
  if (!cfg && !service) {
    return {
      providerId,
      state: 'stopped',
      running: false,
      online: false,
      checkedAt: Date.now(),
      error: '该 Provider 没有配置本地服务'
    }
  }
  if (cfg?.stopScript?.trim()) await runStopScript(providerId, cfg)
  await terminateService(providerId, service)
  if (service) {
    appendLog(service, '[pi studio] 已请求停止本地服务')
    services.delete(providerId)
  }

  // 进程记录被清理后仍保留上次的命令与输出，便于对照启动过程
  const previous = lastStatus.get(providerId)
  const base = {
    providerId,
    running: false,
    checkedAt: Date.now(),
    command: service?.command ?? previous?.command,
    log: tailLog(service) ?? previous?.log
  }
  if (options?.verify === false) {
    const status: LocalServiceStatus = { ...base, state: 'stopped', online: false }
    emit(status)
    return status
  }

  const probe = await probeProvider(providerId, 2_000)
  const status: LocalServiceStatus = {
    ...base,
    state: probe.ok ? 'error' : 'stopped',
    online: probe.ok,
    error: probe.ok ? '停止失败：端口仍有进程在监听，请检查启动脚本是否带守护或自动重启逻辑' : undefined
  }
  emit(status)
  return status
}

/** 是否有由 Pi Studio 拉起且仍在运行的本地服务（用于关闭本地模式 / 删除 provider 前清理） */
export function isLocalServiceRunning(providerId: string): boolean {
  const service = services.get(providerId)
  return Boolean(service && service.child.exitCode === null)
}

/** 确保 provider 在线；离线且允许自动启动时执行启动脚本。返回警告文案（无警告为 undefined） */
export async function ensureProviderOnline(providerId: string): Promise<string | undefined> {
  const cfg = await getLocalConfig(providerId)
  if (!cfg) return undefined
  activeProviders.add(providerId)
  const probe = await probeProvider(providerId, 2_500)
  if (probe.ok) return undefined
  if (!cfg.autoStart) {
    return `本地服务 ${providerId} 未在线；已启用自动启动后会在使用该模型时执行启动脚本`
  }
  lastAutoStart.set(providerId, Date.now())
  const status = await startLocalService(providerId)
  return status.online
    ? undefined
    : `本地服务 ${providerId} 启动失败：${status.error ?? '健康检查未通过'}`
}

/** 结束由 Pi Studio 拉起的所有本地服务（退出应用时调用） */
export async function stopAllLocalServices(): Promise<void> {
  stopMonitor()
  const targets = [...services.keys()]
  await Promise.allSettled(
    targets.map(async (providerId) => {
      const cfg = await getLocalConfig(providerId)
      if (cfg && !cfg.stopOnExit) return
      // 退出流程不再做健康检查，尽快释放进程后让应用退出
      await stopLocalService(providerId, { verify: false })
    })
  )
}

function stopMonitor(): void {
  if (monitor) {
    clearInterval(monitor)
    monitor = null
  }
}

/** 保持使用中的本地模型在线：健康检查失败时按冷却时间自动重启 */
function ensureMonitor(): void {
  if (monitor) return
  monitor = setInterval(() => {
    void (async () => {
      const ids = [...activeProviders]
      await Promise.allSettled(
        ids.map(async (providerId) => {
          const cfg = await getLocalConfig(providerId)
          if (!cfg?.autoStart) return
          const probe = await probeProvider(providerId, 2_000)
          if (probe.ok) return
          const last = lastAutoStart.get(providerId) ?? 0
          if (Date.now() - last < 60_000) return
          lastAutoStart.set(providerId, Date.now())
          await startLocalService(providerId)
        })
      )
    })()
  }, 10_000)
  monitor.unref?.()
}

export function activateProvider(providerId: string): void {
  activeProviders.add(providerId)
  ensureMonitor()
}

export function deactivateProvider(providerId: string): void {
  activeProviders.delete(providerId)
}

/** 当前状态快照（用于页面首次加载时避免逐个探测过慢） */
export function cachedLocalStatus(providerId: string): LocalServiceStatus | undefined {
  return lastStatus.get(providerId)
}

export function describeScript(script: string): string {
  const name = basename(script.trim())
  return name || script.trim()
}
