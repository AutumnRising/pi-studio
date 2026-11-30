import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { userDataDir } from '../paths'
import { downloadFrom, type DownloadProgress, type TunnelState } from './tunnel'

/**
 * ngrok 作为「不买域名也能有固定地址」的第三条通道：
 * 免费账号自带一个 *.ngrok-free.app 静态域名，重启不变。
 */
const CDN = 'https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable'
const MIN_SIZE = 4 * 1024 * 1024

export function bundledNgrok(): string {
  return join(userDataDir(), 'bin', process.platform === 'win32' ? 'ngrok.exe' : 'ngrok')
}

export async function resolveNgrok(explicit?: string): Promise<string> {
  if (explicit && existsSync(explicit)) return explicit
  const bundled = bundledNgrok()
  if (existsSync(bundled)) return bundled
  const command = process.platform === 'win32' ? 'where' : 'which'
  return new Promise((resolve) => {
    execFile(command, ['ngrok'], { windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve('')
        return
      }
      const first = String(stdout).split(/\r?\n/u).map((line) => line.trim()).find(Boolean)
      resolve(first ?? '')
    })
  })
}

function assetUrl(): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  return `${CDN}-${os}-${arch}.zip`
}

function unzip(zip: string, dest: string): Promise<void> {
  const powershell = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const quote = (value: string): string => `'${value.replace(/'/gu, "''")}'`
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath ${quote(zip)} -DestinationPath ${quote(dest)} -Force`
        ],
        { windowsHide: true, timeout: 60_000 },
        (error) => (error ? reject(new Error(`解压失败：${error.message}`)) : resolve())
      )
    })

  if (process.platform !== 'win32') {
    return new Promise((resolve, reject) => {
      execFile('unzip', ['-o', zip, '-d', dest], { windowsHide: true }, (error) =>
        error ? reject(new Error(`解压失败：${error.message}`)) : resolve()
      )
    })
  }
  // Windows 10+ 自带 bsdtar，能直接解 zip；没有就退回 PowerShell
  const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  if (!existsSync(tar)) return powershell()
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', zip, '-C', dest], { windowsHide: true, timeout: 60_000 }, (error) =>
      error ? powershell().then(resolve, reject) : resolve()
    )
  })
}

function findBinary(dir: string, name: string): string {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = findBinary(full, name)
      if (nested) return nested
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return full
    }
  }
  return ''
}

function verifyBinary(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, ['--version'], { windowsHide: true, timeout: 20_000 }, (error, stdout) => {
      if (error) reject(new Error('ngrok 无法运行，下载内容可能不完整'))
      else if (!/ngrok version/iu.test(String(stdout))) reject(new Error('下载的不是 ngrok 可执行文件'))
      else resolve()
    })
  })
}

/** 下载官方 zip → 解压 → 校验 → 落到 userData/bin/ngrok.exe */
export async function downloadNgrok(
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ path: string; source: string }> {
  const dir = join(userDataDir(), 'bin')
  await mkdir(dir, { recursive: true })
  const target = bundledNgrok()
  const zip = `${target}.download.zip`
  const temp = await mkdtemp(join(tmpdir(), 'pi-ngrok-'))

  onProgress?.({ active: true, source: '', received: 0, total: 0, speed: 0 })
  try {
    const url = assetUrl()
    await downloadFrom(url, zip, (received, total, speed) => {
      onProgress?.({ active: true, source: 'ngrok 官方 CDN', received, total, speed })
    })
    const size = (await stat(zip)).size
    if (size < MIN_SIZE) throw new Error(`文件只有 ${Math.round(size / 1024)} KB，内容不完整`)
    await unzip(zip, temp)
    const bin = findBinary(temp, process.platform === 'win32' ? 'ngrok.exe' : 'ngrok')
    if (!bin) throw new Error('压缩包里没有 ngrok 可执行文件')
    await chmod(bin, 0o755).catch(() => undefined)
    await verifyBinary(bin)
    await unlink(target).catch(() => undefined)
    await copyFile(bin, target)
    onProgress?.({ active: false, source: 'ngrok 官方 CDN', received: size, total: size, speed: 0 })
    return { path: target, source: 'ngrok 官方 CDN' }
  } finally {
    await unlink(zip).catch(() => undefined)
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 常见 ngrok 错误码 → 一句人话，其余保留原始第一行 */
function explainNgrokError(raw: string): string {
  const code = raw.match(/ERR_NGROK_\d+/u)?.[0] ?? ''
  const first = raw.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? 'ngrok 连接失败'
  const hints: Record<string, string> = {
    ERR_NGROK_105: 'authtoken 不合法，请到 ngrok dashboard 重新复制',
    ERR_NGROK_107: 'authtoken 与账号不匹配',
    ERR_NGROK_120: '账号未验证邮箱，激活后才能建隧道',
    ERR_NGROK_3200: '这个域名不在你的 ngrok 账号下，请先在 Domains 里保留',
    ERR_NGROK_8012: '连不上 ngrok 服务，请检查网络或代理',
    ERR_NGROK_9009: '免费账号同时只能开一条隧道'
  }
  const hint = hints[code]
  // 原文往往是带换行的长句子，有中文解释时就只留解释 + 错误码
  return hint ? `${hint}（${code}）` : first
}

interface NgrokHooks {
  onChange: (state: TunnelState, url: string, detail: string) => void
}

function normalizeDomain(input: string): string {
  const value = input.trim().replace(/\/+$/u, '')
  if (!value) return ''
  if (/^https?:\/\//iu.test(value)) return value.replace(/^http:\/\//iu, 'https://')
  return `https://${value}`
}

/**
 * ngrok 隧道：`ngrok http <port> --url https://<静态域名>`。
 * token 走环境变量 NGROK_AUTHTOKEN，不出现在进程命令行里。
 */
export class NgrokTunnel {
  private child: ChildProcess | null = null
  private state: TunnelState = 'off'
  private url = ''
  private detail = ''
  private timer: NodeJS.Timeout | null = null

  constructor(private hooks: NgrokHooks) {}

  get snapshot(): { state: TunnelState; url: string; detail: string } {
    return { state: this.state, url: this.url, detail: this.detail }
  }

  private emit(state: TunnelState, detail?: string): void {
    this.state = state
    if (detail !== undefined) this.detail = detail
    this.hooks.onChange(this.state, this.url, this.detail)
  }

  async start(port: number, bin: string, options: { token: string; domain: string }): Promise<void> {
    if (this.child) return
    if (!bin || !existsSync(bin)) {
      this.emit('error', '未找到 ngrok，可点击「下载」自动获取，或选择已有文件')
      return
    }
    const token = options.token.trim()
    const domain = normalizeDomain(options.domain)
    if (!token) {
      this.emit('error', 'ngrok 需要 authtoken：dashboard → Getting Started → Your Authtoken')
      return
    }
    if (!domain) {
      this.emit('error', 'ngrok 需要固定域名：dashboard → Universal Gateway → Domains')
      return
    }

    this.url = ''
    this.emit('starting', '正在连接 ngrok…')

    const child = spawn(
      bin,
      ['http', `127.0.0.1:${port}`, '--log', 'stdout', '--log-format', 'json', `--url=${domain}`],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NGROK_AUTHTOKEN: token }
      }
    )
    this.child = child

    let buffer = ''
    const fail = (message: string): void => {
      if (this.state === 'error') return
      this.emit('error', message)
      child.kill()
    }
    const consume = (chunk: string): void => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/u)
      buffer = lines.pop() ?? ''
      if (buffer.length > 8192) buffer = buffer.slice(-4096)
      for (const line of lines) {
        const text = line.trim()
        if (!text) continue
        if (text.startsWith('{')) {
          let record: Record<string, unknown> | null = null
          try {
            record = JSON.parse(text) as Record<string, unknown>
          } catch {
            record = null
          }
          if (!record) continue
          const level = String(record.lvl ?? '')
          const rawError = String(record.err ?? '')
          const fatal =
            /ERR_NGROK_\d+/u.test(rawError) &&
            (level === 'eror' || level === 'crit' || /ERROR terminating/iu.test(String(record.msg ?? '')))
          if (fatal) {
            fail(explainNgrokError(rawError))
            return
          }
          if (record.msg === 'started tunnel' && record.url) {
            this.url = String(record.url).replace(/\/+$/u, '')
            this.emit('online', 'ngrok 隧道已就绪')
            return
          }
          continue
        }
        // 旧版本或 --log-format 不生效时的纯文本兜底
        if (/ERR_NGROK_\d+/u.test(text)) {
          fail(explainNgrokError(text))
          return
        }
        const match = text.match(/url=(https:\/\/[^\s]+)/u)
        if (match && !this.url) {
          this.url = match[1].replace(/\/+$/u, '')
          this.emit('online', 'ngrok 隧道已就绪')
        }
      }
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
        this.emit('error', 'ngrok 进程已退出')
      }
    })

    this.timer = setTimeout(() => {
      if (this.state === 'starting') this.emit('error', 'ngrok 启动超时，请检查网络能否访问 ngrok 服务')
    }, 40_000)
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
