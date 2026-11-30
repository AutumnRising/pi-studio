import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import type { PiRecord } from '@shared/types'

const execFileAsync = promisify(execFile)

interface Pending {
  resolve: (value: PiRecord) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface PiStartOptions {
  cwd: string
  sessionFile?: string
  modelKey?: string
  thinkingLevel?: string
  /** 分类总开关关闭时传给 pi，子项配置保持不变 */
  noSkills?: boolean
  noExtensions?: boolean
  noMcp?: boolean
  /** 逐项工具开关，形如 `+grep` / `-bash`，作为 --tools 传入 */
  tools?: string[]
  /** 关闭全部内置工具，但保留插件/自定义工具（--no-builtin-tools） */
  noBuiltinTools?: boolean
}

type EventSink = (paneId: string, event: PiRecord) => void

function quoteCmd(value: string): string {
  return `"${value.replace(/"/gu, '""')}"`
}

export class PiSession {
  readonly paneId: string
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private pending = new Map<string, Pending>()
  private counter = 0
  private sink: EventSink
  private closed = false
  private stderrTail: string[] = []

  constructor(paneId: string, sink: EventSink) {
    this.paneId = paneId
    this.sink = sink
  }

  get alive(): boolean {
    return this.child !== null && !this.closed
  }

  get lastStderr(): string {
    return this.stderrTail.join('\n')
  }

  async start(options: PiStartOptions, command: string): Promise<{ sessionId?: string; sessionFile?: string; model?: PiRecord }> {
    if (!existsSync(options.cwd)) throw new Error(`项目目录不存在：${options.cwd}`)
    const args = ['--mode', 'rpc']
    if (options.sessionFile) args.push('--session', options.sessionFile)
    if (options.modelKey) {
      const [provider, ...rest] = options.modelKey.split('/')
      if (provider && rest.length) {
        args.push('--provider', provider, '--model', rest.join('/'))
      }
    }
    if (options.thinkingLevel) args.push('--thinking', options.thinkingLevel)
    if (options.tools && options.tools.length > 0) args.push('--tools', options.tools.join(','))
    if (options.noBuiltinTools) args.push('--no-builtin-tools')
    if (options.noSkills) args.push('--no-skills')
    if (options.noExtensions) args.push('--no-extensions')
    if (options.noMcp) args.push('--no-mcp')

    const resolved = await resolvePiExecutable(command)
    const env = {
      ...process.env,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      TERM: 'dumb'
    }

    let child: ChildProcessWithoutNullStreams
    if (resolved.endsWith('.js') || resolved.endsWith('.mjs')) {
      child = spawn(process.execPath, [resolved, ...args], {
        cwd: options.cwd,
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true
      })
    } else if (process.platform === 'win32' && /\.(cmd|bat)$/iu.test(resolved)) {
      const line = `"${[resolved, ...args].map(quoteCmd).join(' ')}"`
      child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
        cwd: options.cwd,
        env,
        windowsHide: true,
        // 关闭 Node 的二次转义，保持 cmd 期望的 ""path" "arg"" 形式
        windowsVerbatimArguments: true
      })
    } else {
      child = spawn(resolved, args, { cwd: options.cwd, env, windowsHide: true })
    }

    this.child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.consume(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/u)) {
        if (!line.trim()) continue
        this.stderrTail.push(line)
        if (this.stderrTail.length > 40) this.stderrTail.shift()
      }
      this.sink(this.paneId, { type: 'process_stderr', stderr: chunk.slice(0, 4000) })
    })
    child.on('error', (error) => {
      this.emitExit(null, null, error.message)
    })
    child.on('exit', (code, signal) => {
      this.emitExit(code, signal)
    })
    child.stdin.on('error', () => {
      // The exit handler reports the actionable failure.
    })

    const state = await this.send({ type: 'get_state' }, 40_000)
    const data = (state.data ?? {}) as PiRecord
    return {
      sessionId: data.sessionId,
      sessionFile: data.sessionFile,
      model: data.model
    }
  }

  private emitExit(code: number | null, signal: NodeJS.Signals | null, error?: string): void {
    if (this.closed) return
    this.closed = true
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(error || `pi 进程已退出（code=${code ?? 'null'}）`))
    }
    this.pending.clear()
    this.sink(this.paneId, {
      type: 'process_exit',
      code,
      signal,
      error: error ?? null,
      stderr: this.stderrTail.slice(-12).join('\n')
    })
  }

  private consume(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/u, '')
      this.buffer = this.buffer.slice(index + 1)
      if (line.trim()) this.handleLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  private handleLine(line: string): void {
    let record: PiRecord
    try {
      record = JSON.parse(line) as PiRecord
    } catch {
      this.sink(this.paneId, { type: 'protocol_error', line: line.slice(0, 800) })
      return
    }
    if (record.type === 'response' && typeof record.id === 'string') {
      const pending = this.pending.get(record.id)
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(record.id)
        pending.resolve(record)
        return
      }
    }
    this.sink(this.paneId, record)
  }

  send(command: PiRecord, timeoutMs = 60_000): Promise<PiRecord> {
    if (!this.child || this.closed) {
      return Promise.reject(new Error('pi 会话尚未启动或已结束'))
    }
    const id = typeof command.id === 'string' ? command.id : `c${++this.counter}_${Date.now().toString(36)}`
    const payload = { ...command, id }
    return new Promise<PiRecord>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`pi 命令超时：${String(command.type)}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child!.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8')
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  respondUi(response: PiRecord): void {
    if (!this.child || this.closed) return
    try {
      this.child.stdin.write(`${JSON.stringify({ type: 'extension_ui_response', ...response })}\n`, 'utf8')
    } catch {
      // ignore
    }
  }

  async stop(): Promise<void> {
    if (!this.child || this.closed) {
      this.closed = true
      return
    }
    const child = this.child
    this.closed = true
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('pi 会话已停止'))
    }
    this.pending.clear()
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          // ignore
        }
        resolve()
      }, 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

const execCache = new Map<string, string>()

export async function resolvePiExecutable(command: string): Promise<string> {
  const cached = execCache.get(command)
  if (cached) return cached
  if (existsSync(command)) {
    execCache.set(command, command)
    return command
  }
  try {
    const finder = process.platform === 'win32' ? 'where' : 'which'
    const { stdout } = await execFileAsync(finder, [command], { timeout: 5000, windowsHide: true })
    const candidates = stdout.split(/\r?\n/u).map((s) => s.trim()).filter(Boolean)
    // Windows 上 npm 会同时生成无扩展名的 sh 脚本与 .cmd 包装；
    // 直接 spawn 无扩展名文件会 ENOENT，因此优先选择可执行包装。
    const picked =
      candidates.find((item) => /\.(exe|cmd|bat)$/iu.test(item)) ??
      candidates.find((item) => /\.(js|mjs|cjs)$/iu.test(item)) ??
      candidates[0]
    if (picked) {
      const resolved =
        process.platform === 'win32' && !/\.[a-z0-9]+$/iu.test(picked) && existsSync(`${picked}.cmd`)
          ? `${picked}.cmd`
          : picked
      execCache.set(command, resolved)
      return resolved
    }
  } catch {
    // fall through
  }
  execCache.set(command, command)
  return command
}

/** 统一以一次性子进程方式调用 pi（--version / --list-models 等），处理 .js 与 .cmd 包装差异。 */
export async function piExec(
  command: string,
  args: string[],
  options: { timeout?: number; cwd?: string } = {}
): Promise<string> {
  const resolved = await resolvePiExecutable(command)
  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' }
  const base = {
    timeout: options.timeout ?? 20_000,
    cwd: options.cwd,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    env
  }
  if (/\.(js|mjs|cjs)$/iu.test(resolved)) {
    const { stdout } = await execFileAsync(process.execPath, [resolved, ...args], {
      ...base,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' }
    })
    return stdout
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/iu.test(resolved)) {
    const line = `"${[resolved, ...args].map(quoteCmd).join(' ')}"`
    const { stdout } = await execFileAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
      ...base,
      windowsVerbatimArguments: true
    })
    return stdout
  }
  const { stdout } = await execFileAsync(resolved, args, base)
  return stdout
}

export async function piVersion(command: string): Promise<string> {
  try {
    const stdout = await piExec(command, ['--version'], { timeout: 10_000 })
    return stdout.trim().split(/\r?\n/u)[0] || 'unknown'
  } catch (error) {
    return `unavailable: ${error instanceof Error ? error.message : String(error)}`
  }
}

export class PiManager {
  private sessions = new Map<string, PiSession>()
  private sink: EventSink

  constructor(sink: EventSink) {
    this.sink = sink
  }

  async start(paneId: string, options: PiStartOptions, command: string) {
    await this.stop(paneId)
    const session = new PiSession(paneId, this.sink)
    this.sessions.set(paneId, session)
    try {
      return await session.start(options, command)
    } catch (error) {
      this.sessions.delete(paneId)
      await session.stop()
      throw error
    }
  }

  get(paneId: string): PiSession | undefined {
    return this.sessions.get(paneId)
  }

  async command(paneId: string, command: PiRecord, timeoutMs?: number): Promise<PiRecord> {
    const session = this.sessions.get(paneId)
    if (!session) throw new Error('该对话尚未连接 pi')
    return session.send(command, timeoutMs)
  }

  respondUi(paneId: string, response: PiRecord): void {
    this.sessions.get(paneId)?.respondUi(response)
  }

  async stop(paneId: string): Promise<void> {
    const session = this.sessions.get(paneId)
    if (!session) return
    this.sessions.delete(paneId)
    await session.stop()
  }

  async stopAll(): Promise<void> {
    const all = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(all.map((s) => s.stop()))
  }
}
