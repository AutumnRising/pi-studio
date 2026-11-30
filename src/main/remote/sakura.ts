import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { userDataDir } from '../paths'
import { downloadFrom, type DownloadProgress, type TunnelState } from './tunnel'
import type { SakuraAccount, SakuraTunnel } from '../../shared/types'

/**
 * 樱花 frp：把官方客户端换成本机 frpc 子进程，用访问密钥直接拉隧道配置。
 * 好处是不用装 SakuraLauncher，也不用把账号密码交给 Pi Studio——
 * frpc 只需要「访问密钥 + 隧道 ID」，这两样都能在面板上单独重置。
 */
const API = 'https://api.natfrp.com/v4'
const CDN = 'https://nya.globalslb.net/natfrp/client/frpc'
const FALLBACK_VERSION = '0.51.0-sakura-15.1'
const MIN_SIZE = 8 * 1024 * 1024
/**
 * 樱花访问密钥有两种长度：新申请/部分账号是 16 位，重置后会变成 32 位。
 * 两种都是小写字母数字，这里只做形状校验（精确到 16 或 32），对错交给服务端。
 */
const TOKEN_PATTERN = /^(?:[0-9a-z]{16}|[0-9a-z]{32})$/iu

/** 隧道在节点上真正跑起来时的日志，frpc 的这几句都是中文 */
const ONLINE_PATTERN = /启动成功|start proxy success|successfully started/iu
/** 这几类错误重试也没用，直接停掉给结论 */
const FATAL_PATTERN =
  /访问密钥(长度错误|输入有误|无效)|\[40[13]\]|token.*(not match|invalid)|隧道.*(不存在|没有权限)|实名认证|账号.*(封禁|限制)/iu

interface RawUser {
  id?: number
  name?: string
  speed?: string
  realname?: number
  group?: { name?: string }
  traffic?: number[]
  sign?: { signed?: boolean; days?: number; traffic?: number; last?: number }
}

interface RawTunnel {
  id?: number
  name?: string
  type?: string
  node?: number
  online?: boolean
  status?: number
  status_reason?: string
  remote?: string | number
  local_port?: number
}

function unwrap<T>(body: unknown): T {
  const payload = body as { code?: number; msg?: string; data?: unknown }
  if (typeof payload?.code === 'number' && payload.code !== 0 && payload.code !== 200) {
    throw new Error(payload.msg || `樱花 API 返回错误 ${payload.code}`)
  }
  return (payload?.data ?? body) as T
}

async function request<T>(path: string, token?: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      headers: {
        accept: 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      signal: AbortSignal.timeout(15_000)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`连不上樱花 API（${message}），请检查网络或代理`)
  }
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`樱花 API 返回了非 JSON 内容（HTTP ${response.status}）`)
  }
  return unwrap<T>(body)
}

export function looksLikeToken(value: string): boolean {
  return TOKEN_PATTERN.test(value.trim())
}

export async function fetchAccount(token: string): Promise<SakuraAccount> {
  if (!looksLikeToken(token)) throw new Error('访问密钥应为 16 或 32 位字母数字，请到面板「用户信息 → 账号信息」重新复制')
  const raw = await request<RawUser>('/user/info', token.trim())
  const traffic = Array.isArray(raw.traffic) ? raw.traffic : [0, 0]
  const sign = raw.sign ?? {}
  return {
    id: Number(raw.id ?? 0),
    name: String(raw.name ?? ''),
    speed: String(raw.speed ?? ''),
    group: String(raw.group?.name ?? ''),
    realname: Number(raw.realname ?? 0) > 0,
    trafficUsed: Number(traffic[0] ?? 0),
    trafficLeft: Number(traffic[1] ?? 0),
    signed: sign.signed === true,
    signDays: Number(sign.days ?? 0),
    signTraffic: Number(sign.traffic ?? 0),
    lastSign: Number(sign.last ?? 0)
  }
}

export async function fetchTunnels(token: string): Promise<SakuraTunnel[]> {
  if (!looksLikeToken(token)) throw new Error('访问密钥应为 16 或 32 位字母数字')
  const [list, nodes] = await Promise.all([
    request<RawTunnel[]>('/tunnels', token.trim()),
    request<Record<string, { host?: string }>>('/nodes', token.trim()).catch(
      () => ({}) as Record<string, { host?: string }>
    )
  ])
  return (Array.isArray(list) ? list : [])
    .map((item) => {
      const host = nodes[String(item.node)]?.host ?? ''
      const remote = String(item.remote ?? '')
      // TCP 隧道是「节点域名:远程端口」，HTTP(S) 隧道直接是绑定域名。
      // TCP 只转发明文，而 Pi Studio 的遥控服务本身是 http，所以这里必须给 http：
      // 写成 https 会让手机按 TLS 握手，必然拿到「证书校验没通过」再让用户手动退一次。
      const url =
        item.type === 'http' || item.type === 'https'
          ? remote.startsWith('http')
            ? remote
            : `${item.type === 'https' ? 'https' : 'http'}://${remote}`
          : host && remote
            ? `http://${host}:${remote}`
            : ''
      return {
        id: Number(item.id ?? 0),
        name: String(item.name ?? ''),
        type: String(item.type ?? ''),
        node: Number(item.node ?? 0),
        online: item.online === true,
        status: Number(item.status ?? 0),
        statusReason: String(item.status_reason ?? ''),
        remote,
        localPort: Number(item.local_port ?? 0),
        url
      }
    })
    .filter((item) => item.id > 0)
}

export function bundledFrpc(): string {
  return join(userDataDir(), 'bin', process.platform === 'win32' ? 'frpc-sakura.exe' : 'frpc-sakura')
}

export function frpcWorkDir(): string {
  // frpc 会把自动 HTTPS 的自签证书写在工作目录，统一放到 userData/sakura 下
  return join(userDataDir(), 'sakura')
}

export async function resolveFrpc(explicit?: string): Promise<string> {
  if (explicit && existsSync(explicit)) return explicit
  const bundled = bundledFrpc()
  if (existsSync(bundled)) return bundled
  const command = process.platform === 'win32' ? 'where' : 'which'
  return new Promise((resolve) => {
    execFile(command, ['frpc'], { windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve('')
        return
      }
      const first = String(stdout)
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .find(Boolean)
      resolve(first ?? '')
    })
  })
}

async function verifyFrpc(path: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(path, ['-v'], { windowsHide: true, timeout: 20_000 }, (error, stdout) => {
      if (error) {
        reject(new Error(`frpc 无法运行：${error.message}`))
        return
      }
      if (!/sakura/u.test(String(stdout))) {
        reject(new Error('这个文件不是樱花分发的 frpc，请重新下载'))
        return
      }
      resolve()
    })
  })
}

async function md5(path: string): Promise<string> {
  const buffer = await readFile(path)
  return createHash('md5').update(buffer).digest('hex')
}

interface ClientInfo {
  frpc: { ver: string; archs: Record<string, { url: string; hash?: string; size?: number }> }
}

export async function fetchClientInfo(): Promise<ClientInfo> {
  return request<ClientInfo>('/system/clients')
}

function archKey(): string {
  if (process.platform !== 'win32') return 'linux_amd64'
  return process.arch === 'arm64' ? 'windows_arm64' : 'windows_amd64'
}

export async function downloadFrpc(
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ path: string; version: string }> {
  const dir = join(userDataDir(), 'bin')
  await mkdir(dir, { recursive: true })
  const target = bundledFrpc()
  const temp = `${target}.download`

  let version = FALLBACK_VERSION
  let url = `${CDN}/${FALLBACK_VERSION}/${process.platform === 'win32' ? 'frpc_windows_amd64.exe' : 'frpc_linux_amd64'}`
  let hash = ''
  try {
    const info = await fetchClientInfo()
    const asset = info.frpc?.archs?.[archKey()]
    if (asset?.url) {
      version = info.frpc.ver || version
      url = asset.url
      hash = asset.hash ?? ''
    }
  } catch {
    // 拿不到版本表就用兜底地址，后面靠 -v 校验
  }

  onProgress?.({ active: true, source: '樱花官方 CDN', received: 0, total: 0, speed: 0 })
  try {
    await downloadFrom(url, temp, (received, total, speed) => {
      onProgress?.({ active: true, source: '樱花官方 CDN', received, total, speed })
    })
    const size = (await stat(temp)).size
    if (size < MIN_SIZE) throw new Error(`文件只有 ${Math.round(size / 1024)} KB，内容不完整`)
    if (hash) {
      const actual = await md5(temp)
      if (actual !== hash.toLowerCase()) throw new Error('文件校验失败，可能下载被中间层篡改，请重试')
    }
    await chmod(temp, 0o755).catch(() => undefined)
    await verifyFrpc(temp)
    await unlink(target).catch(() => undefined)
    await rename(temp, target)
    onProgress?.({ active: false, source: '樱花官方 CDN', received: size, total: size, speed: 0 })
    return { path: target, version }
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    const message = error instanceof Error ? error.message : String(error)
    onProgress?.({
      active: false,
      source: '樱花官方 CDN',
      received: 0,
      total: 0,
      speed: 0,
      error: message
    })
    throw new Error(`下载 frpc 失败：${message}`)
  }
}

interface SakuraHooks {
  onChange: (state: TunnelState, detail: string) => void
}

/**
 * frpc 自己会重连，进程不退；所以「连上了」只能靠日志判断。
 * 30 秒还没看到启动成功就认为失败，把最后一条 warn/error 透出去。
 */
export class SakuraFrpc {
  private child: ChildProcess | null = null
  private state: TunnelState = 'off'
  private detail = ''
  private buffer = ''
  private lines: string[] = []
  private timer: NodeJS.Timeout | null = null

  constructor(private hooks: SakuraHooks) {}

  get running(): boolean {
    return this.child !== null
  }

  get snapshot(): { state: TunnelState; detail: string } {
    return { state: this.state, detail: this.detail }
  }

  private emit(state: TunnelState, detail: string): void {
    this.state = state
    this.detail = detail
    this.hooks.onChange(state, detail)
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  async start(bin: string, token: string, ids: string[]): Promise<void> {
    if (this.child) return
    if (!bin || !existsSync(bin)) {
      this.emit('error', '未找到 frpc，点「下载 frpc」自动获取')
      return
    }
    if (!looksLikeToken(token)) {
      this.emit('error', '访问密钥应为 16 或 32 位字母数字，请到面板重新复制')
      return
    }
    const targets = ids.map((id) => id.trim()).filter(Boolean)
    if (targets.length === 0) {
      this.emit('error', '先选一条要启动的隧道')
      return
    }

    this.buffer = ''
    this.lines = []
    this.emit('starting', '正在拉取隧道配置…')

    const cwd = frpcWorkDir()
    await mkdir(cwd, { recursive: true })

    const child = spawn(
      bin,
      ['-f', `${token.trim()}:${targets.join(',')}`, '-n', '--disable_log_color'],
      { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    this.child = child

    const consume = (chunk: Buffer | string): void => {
      this.buffer += String(chunk)
      const parts = this.buffer.split(/\r?\n/u)
      this.buffer = parts.pop() ?? ''
      for (const raw of parts) {
        const line = raw.replace(/\u001b\[[0-9;]*m/gu, '').trim()
        if (!line) continue
        this.lines.push(line)
        if (this.lines.length > 80) this.lines.shift()
        if (ONLINE_PATTERN.test(line)) {
          this.clearTimer()
          this.emit('online', '隧道已启动，双击测试地址确认能打开')
          continue
        }
        if (FATAL_PATTERN.test(line)) {
          this.clearTimer()
          this.emit('error', line.replace(/^\S+\s+\[[EWI]\]\s*/u, ''))
          void this.stop()
          return
        }
      }
    }

    child.stdout?.on('data', consume)
    child.stderr?.on('data', consume)

    child.on('error', (error) => {
      this.child = null
      this.clearTimer()
      this.emit('error', error.message)
    })

    child.on('exit', (code) => {
      this.child = null
      this.clearTimer()
      if (this.state === 'online' || this.state === 'starting') {
        const last = [...this.lines].reverse().find((line) => /\[[WE]\]|^\[\d{3}\]/u.test(line))
        this.emit(
          'error',
          last ? last.replace(/^\S+\s+\[[EWI]\]\s*/u, '') : `frpc 已退出（code ${code ?? '?'}）`
        )
      }
    })

    this.timer = setTimeout(() => {
      if (this.state !== 'starting') return
      const last = [...this.lines].reverse().find((line) => /\[[WE]\]|^\[\d{3}\]/u.test(line))
      this.emit(
        'error',
        last
          ? last.replace(/^\S+\s+\[[EWI]\]\s*/u, '')
          : '30 秒内没有连上节点，请检查网络或换一个节点'
      )
      void this.stop()
    }, 30_000)
  }

  async stop(): Promise<void> {
    this.clearTimer()
    const child = this.child
    this.child = null
    if (child && !child.killed) {
      child.kill()
      // Windows 下 frpc 是单进程，kill 足够；再补一刀防止残留
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // 已经退了
        }
      }, 1500).unref?.()
    }
    if (this.state !== 'off') this.emit('off', '已停止')
  }
}
