import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { chmod, mkdir, open, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { net } from 'electron'
import { userDataDir } from '../paths'

export type TunnelState = 'off' | 'starting' | 'online' | 'error'

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/iu
const DOWNLOAD_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download'

/** 下载进度：source 为空表示还在测速选源 */
export interface DownloadProgress {
  active: boolean
  source: string
  received: number
  total: number
  /** 字节/秒 */
  speed: number
  error?: string
}

interface DownloadSource {
  label: string
  url: string
}

/**
 * GitHub release 在国内经常只有几 KB/s，所以默认同时探测官方与几个公共镜像，
 * 选最快的那个下载；镜像挂了或返回错误页会在探测/校验阶段被淘汰。
 */
const MIRRORS: { label: string; prefix: string }[] = [
  { label: 'GitHub 官方', prefix: '' },
  { label: 'gh.monlor.com', prefix: 'https://gh.monlor.com/' },
  { label: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { label: 'ghfast.top', prefix: 'https://ghfast.top/' }
]

/** 探测时抓这么多字节即可判断速度，不必下完整个文件 */
const PROBE_BYTES = 400 * 1024
const PROBE_TIMEOUT = 6000
/** 低于这个速度视为不可用：55MB 按 40KB/s 也要二十分钟 */
const MIN_SPEED = 40 * 1024
const STALL_TIMEOUT = 20_000
const MIN_SIZE = 5 * 1024 * 1024

export function bundledCloudflared(): string {
  return join(userDataDir(), 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
}

async function onPath(): Promise<string> {
  const command = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
      execFile(command, ['cloudflared'], { windowsHide: true }, (error, stdout) => {
        if (error) reject(error)
        else resolve({ stdout: String(stdout) })
      })
    })
    const first = stdout.split(/\r?\n/u).map((line) => line.trim()).find(Boolean)
    return first ?? ''
  } catch {
    return ''
  }
}

export async function resolveCloudflared(explicit?: string): Promise<string> {
  if (explicit && existsSync(explicit)) return explicit
  const bundled = bundledCloudflared()
  if (existsSync(bundled)) return bundled
  return onPath()
}

function assetName(): string | null {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  if (process.platform === 'win32') return `cloudflared-windows-${arch}.exe`
  if (process.platform === 'linux') return `cloudflared-linux-${arch}`
  // macOS 的发行包是 .tgz，交给用户用 brew 安装更稳妥
  return null
}

/**
 * 走 Electron 的 net 模块下载，自动继承系统代理与证书设置；
 * 直接用 node:https 在配置了 HTTP(S)_PROXY 的机器上会连不上。
 */
function probeSpeed(url: string): Promise<number> {
  return new Promise((resolve) => {
    const started = Date.now()
    let received = 0
    let settled = false
    let request: Electron.ClientRequest | null = null
    let timer: NodeJS.Timeout | null = null

    const finish = (speed: number): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        request?.abort()
      } catch {
        // abort 后再触发的事件忽略
      }
      resolve(speed)
    }

    timer = setTimeout(() => {
      // 超时也没关系，收到多少算多少，便于把「慢但有响应」的源排在后面
      finish(received > 0 ? (received / Math.max(1, Date.now() - started)) * 1000 : 0)
    }, PROBE_TIMEOUT)

    request = net.request({
      method: 'GET',
      url,
      redirect: 'follow',
      headers: { Range: `bytes=0-${PROBE_BYTES - 1}` }
    })
    request.on('response', (response) => {
      if (response.statusCode >= 400) {
        finish(0)
        return
      }
      response.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received >= PROBE_BYTES) finish((received / Math.max(1, Date.now() - started)) * 1000)
      })
      response.on('end', () => {
        // 只回几百字节说明拿到的是错误页/跳转页，按不可用处理
        finish(received >= 16 * 1024 ? (received / Math.max(1, Date.now() - started)) * 1000 : 0)
      })
      response.on('error', () => finish(0))
    })
    request.on('error', () => finish(0))
    request.end()
  })
}

export function downloadFrom(
  url: string,
  file: string,
  onProgress: (received: number, total: number, speed: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    let received = 0
    let total = 0
    let speed = 0
    let lastAt = Date.now()
    let lastBytes = 0
    let request: Electron.ClientRequest | null = null
    let out: ReturnType<typeof createWriteStream> | null = null
    let timer: NodeJS.Timeout | null = null
    let stall: NodeJS.Timeout | null = null

    const cleanup = (): void => {
      if (timer) clearInterval(timer)
      if (stall) clearTimeout(stall)
      try {
        request?.abort()
      } catch {
        // 同上
      }
      out?.destroy()
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const done = (): void => {
      if (settled) return
      settled = true
      if (timer) clearInterval(timer)
      if (stall) clearTimeout(stall)
      resolve()
    }
    const armStall = (): void => {
      if (stall) clearTimeout(stall)
      stall = setTimeout(() => fail(new Error('下载停滞超过 20 秒')), STALL_TIMEOUT)
    }

    request = net.request({ method: 'GET', url, redirect: 'follow' })
    request.on('response', (response) => {
      if (response.statusCode !== 200 && response.statusCode !== 206) {
        response.on('data', () => undefined)
        fail(new Error(`下载失败（HTTP ${response.statusCode}）`))
        return
      }
      const raw = response.headers['content-length']
      total = Number(Array.isArray(raw) ? raw[raw.length - 1] : raw) || 0
      out = createWriteStream(file)
      out.on('error', fail)
      response.on('data', (chunk: Buffer) => {
        received += chunk.length
        out?.write(chunk)
        armStall()
      })
      response.on('end', () => out?.end(() => done()))
      response.on('error', (error) => fail(error))
      timer = setInterval(() => {
        const now = Date.now()
        const elapsed = (now - lastAt) / 1000
        if (elapsed > 0.05) {
          speed = (received - lastBytes) / elapsed
          lastBytes = received
          lastAt = now
        }
        onProgress(received, total, speed)
      }, 400)
      armStall()
    })
    request.on('error', (error) => fail(error))
    request.end()
  })
}

/**
 * Windows 版 cloudflared 由 Cloudflare 做了 Authenticode 签名。
 * 镜像站属于第三方，签名校验能挡住「被替换成木马」的情况。
 */
function verifySignature(file: string): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const escaped = file.replace(/'/gu, "''")
    const script =
      `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'; ` +
      `if ($s.Status -ne 'Valid') { Write-Output ('signature ' + $s.Status); exit 1 }; ` +
      `if ($s.SignerCertificate.Subject -notmatch 'Cloudflare') { Write-Output ('signer ' + $s.SignerCertificate.Subject); exit 2 }; ` +
      'exit 0'
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 30_000 },
      (error, stdout) => {
        if (!error) {
          resolve()
          return
        }
        // 没装 PowerShell 的环境只做魔数校验，不因为缺少校验手段而阻断下载
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          resolve()
          return
        }
        const detail = String(stdout).trim()
        reject(new Error(`镜像文件签名校验未通过（${detail || error.message}）`))
      }
    )
  })
}

/** 校验下载物真的是可执行文件，避免镜像返回 HTML 错误页被当成 exe 保存 */
async function verifyBinary(file: string): Promise<void> {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(4)
    await handle.read(head, 0, 4, 0)
    if (process.platform === 'win32' && head.toString('latin1', 0, 2) !== 'MZ') {
      throw new Error('下载内容不是 Windows 可执行文件')
    }
    if (process.platform === 'linux' && head.toString('latin1') !== '\x7fELF') {
      throw new Error('下载内容不是 Linux 可执行文件')
    }
  } finally {
    await handle.close()
  }
  await verifySignature(file)
  await new Promise<void>((resolve, reject) => {
    execFile(file, ['--version'], { windowsHide: true, timeout: 15_000 }, (error) => {
      if (error) reject(new Error('下载的文件无法运行，可能被镜像替换'))
      else resolve()
    })
  })
}

/** 下载 cloudflared 到 userData/bin：先并发测速，再按速度依次尝试 */
export async function downloadCloudflared(
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ path: string; source: string }> {
  const asset = assetName()
  if (!asset) throw new Error('macOS 请先执行 brew install cloudflared，再回到这里选择路径')
  const dir = join(userDataDir(), 'bin')
  await mkdir(dir, { recursive: true })
  const target = bundledCloudflared()
  const temp = `${target}.download`

  const candidates: DownloadSource[] = MIRRORS.map((mirror) => ({
    label: mirror.label,
    url: `${mirror.prefix}${DOWNLOAD_BASE}/${asset}`
  }))

  onProgress?.({ active: true, source: '', received: 0, total: 0, speed: 0 })
  const probed = await Promise.all(
    candidates.map(async (source) => ({ ...source, speed: await probeSpeed(source.url) }))
  )
  const usable = probed.filter((item) => item.speed >= MIN_SPEED).sort((a, b) => b.speed - a.speed)
  if (usable.length === 0) {
    const best = probed.sort((a, b) => b.speed - a.speed)[0]
    throw new Error(
      `官方与镜像都没测到可用速度（最快 ${best ? Math.round(best.speed / 1024) : 0} KB/s）。` +
        '可以自行下载 cloudflared 后点「选择文件」指定。'
    )
  }

  let lastError: Error | null = null
  for (const source of usable) {
    try {
      await downloadFrom(source.url, temp, (received, total, speed) => {
        onProgress?.({ active: true, source: source.label, received, total, speed })
      })
      const size = (await stat(temp)).size
      if (size < MIN_SIZE) throw new Error(`文件只有 ${Math.round(size / 1024)} KB，内容不完整`)
      await chmod(temp, 0o755).catch(() => undefined)
      await verifyBinary(temp)
      await unlink(target).catch(() => undefined)
      await rename(temp, target)
      onProgress?.({
        active: false,
        source: source.label,
        received: size,
        total: size,
        speed: 0
      })
      return { path: target, source: source.label }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      await unlink(temp).catch(() => undefined)
    }
  }

  throw new Error(
    `下载失败：${lastError?.message ?? '未知错误'}。可自行下载 cloudflared 后点「选择文件」指定。`
  )
}

interface TunnelHooks {
  onChange: (state: TunnelState, url: string, detail: string) => void
}

export interface TunnelOptions {
  /** 是否走固定隧道（named tunnel）：域名由 Cloudflare 侧固定 */
  named?: boolean
  /** 固定隧道 token；属于凭据，只从本机设置读出 */
  token?: string
  /** 固定隧道对外地址，只用于展示与二维码 */
  url?: string
}

/** named tunnel 的「连上了」日志：connIndex 每次重建都会重新打印 */
const NAMED_ONLINE_PATTERN = /Registered tunnel connection|Connection [0-9a-f-]{8,} registered/iu
/** named tunnel 常见的致命错误，命中了就别等到超时 */
const NAMED_ERROR_PATTERN =
  /Invalid tunnel secret|failed to parse token|Unauthorized|Tunnel credentials file not found|Provided Tunnel token is not valid/iu

/**
 * Cloudflare 快速隧道：不需要账号和域名，进程起来后会打印一个
 * https://xxx.trycloudflare.com 地址，手机直接用这个地址访问。
 *
 * 固定隧道（named）：用 Cloudflare Zero Trust 里创建的隧道 token 启动，
 * 对外域名在 Cloudflare 侧配置，重启后地址不变。
 */
export class CloudflaredTunnel {
  private child: ChildProcess | null = null
  private state: TunnelState = 'off'
  private url = ''
  private detail = ''
  private timer: NodeJS.Timeout | null = null

  constructor(private hooks: TunnelHooks) {}

  get running(): boolean {
    return this.child !== null
  }

  get snapshot(): { state: TunnelState; url: string; detail: string } {
    return { state: this.state, url: this.url, detail: this.detail }
  }

  private emit(state: TunnelState, detail?: string): void {
    this.state = state
    if (detail !== undefined) this.detail = detail
    this.hooks.onChange(this.state, this.url, this.detail)
  }

  async start(port: number, bin: string, options: TunnelOptions = {}): Promise<void> {
    if (this.child) return
    if (!bin || !existsSync(bin)) {
      this.emit('error', '未找到 cloudflared，可点击「下载」自动获取，或选择已有文件')
      return
    }
    const token = (options.token ?? '').trim()
    const fixedUrl = (options.url ?? '').trim().replace(/\/+$/u, '')
    const named = options.named === true
    if (named && !token) {
      this.emit('error', '固定隧道需要填写 Cloudflare 隧道 token')
      return
    }
    if (named && !fixedUrl) {
      this.emit('error', '固定隧道需要填写对外域名，例如 https://pi.example.com')
      return
    }

    this.url = ''
    this.emit('starting', named ? '正在连接固定隧道…' : '正在建立隧道…')

    // --no-autoupdate / --loglevel 是顶层 flag，必须放在子命令之前：
    // 放在 `tunnel run` 后面会被 cloudflared 当成未知参数直接退出
    const args = named
      ? ['--no-autoupdate', 'tunnel', 'run', '--token', token]
      : ['--no-autoupdate', '--loglevel', 'info', 'tunnel', '--url', `http://127.0.0.1:${port}`]

    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child

    let buffer = ''
    const consume = (chunk: string): void => {
      buffer += chunk
      if (named) {
        if (NAMED_ERROR_PATTERN.test(buffer)) {
          const line =
            buffer
              .split(/\r?\n/u)
              .map((item) => item.trim())
              .find((item) => NAMED_ERROR_PATTERN.test(item)) ?? '固定隧道连接失败'
          this.emit('error', line)
          child.kill()
          return
        }
        if (!this.url && NAMED_ONLINE_PATTERN.test(buffer)) {
          this.url = fixedUrl
          this.emit('online', '固定隧道已连接，地址不会再变')
        }
      } else {
        const match = buffer.match(URL_PATTERN)
        if (match && !this.url) {
          this.url = match[0]
          this.emit('online', '隧道已就绪')
        }
      }
      const lines = buffer.split(/\r?\n/u).filter((line) => line.trim())
      buffer = lines.slice(-4).join('\n')
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', consume)
    child.stderr?.on('data', consume)

    child.on('error', (error) => {
      this.child = null
      this.emit('error', error.message)
    })
    child.on('exit', () => {
      this.child = null
      if (this.timer) {
        clearTimeout(this.timer)
        this.timer = null
      }
      if (this.state === 'online' || this.state === 'starting') {
        this.url = ''
        this.emit('error', '隧道进程已退出')
      }
    })

    this.timer = setTimeout(() => {
      if (this.state === 'starting') {
        this.emit('error', buffer.trim() || '隧道启动超时，请检查网络能否访问 Cloudflare')
      }
    }, named ? 40_000 : 30_000)
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const child = this.child
    this.child = null
    this.url = ''
    this.state = 'off'
    this.detail = ''
    if (child?.pid) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      } else {
        child.kill('SIGTERM')
      }
    }
    this.hooks.onChange('off', '', '')
  }
}
