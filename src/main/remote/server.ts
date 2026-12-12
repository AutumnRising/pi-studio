import { createReadStream } from 'node:fs'
import { stat, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app } from 'electron'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type {
  RemoteDeviceInfo,
  RemoteLibrary,
  RemoteMessage,
  RemotePaneInfo,
  RemoteUsage,
  RemoteModels,
  RemoteCapabilities,
  RemoteCapabilityKind,
  RemoteSettings,
  RemoteFileContent,
  RemoteFileEntry,
  RemoteFileList,
  RemoteDirEntry,
  RemoteDirListing,
  RemoteProjectInfo,
  RemoteUiResult,
  DeviceCmdAction,
  DeviceCmdArgs,
  DeviceCmdPush,
  DeviceCmdResult,
  LocalDeviceEntry,
  PiRecord
} from '@shared/types'
import mobileHtml from './mobile.html?raw'
import { imageMime } from './images'
import { apkFile, readApkInfo } from './apkStore'
import { saveDeviceReport } from './diagnostics'
import type { TerminalState } from './terminal'

const COOKIE = 'pi_remote'
const MAX_JSON_BODY = 256 * 1024
const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_IMAGES_TOTAL = 16 * 1024 * 1024
const MAX_PROMPT_BODY = 24 * 1024 * 1024
/** 模型正文里引用的本地图片，单张上限（模型常贴截图，给宽一点） */
const MAX_LOCAL_IMAGE_BYTES = 16 * 1024 * 1024
/** 手机上传单个文件上限；再大应该走电脑 */
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024

/**
 * 需要 manage 权限的写接口。新增写接口时把它加进来，
 * 路由里只有这一处统一校验，避免以后漏掉某个接口变成后门。
 */
const MANAGE_ROUTES = new Set([
  '/api/session/rename',
  '/api/session/delete',
  '/api/session/fork',
  '/api/pane/close',
  '/api/pane/reload',
  '/api/pane-model',
  '/api/capability',
  '/api/settings',
  '/api/dir/mkdir',
  '/api/project/create'
])

/** 设备指令的白名单。加动作要同时改手机端的执行器，否则这里放进去了也只是换个错误文案。 */
const DEVICE_CMDS = new Set<DeviceCmdAction>(['info', 'ui', 'tap', 'long', 'key', 'swipe', 'type', 'launch', 'logs', 'shell', 'shot'])

/**
 * 本机控制器的令牌文件（`userData/remote/local-bridge.json`）。
 * 为什么不给电脑上的工具用设备 token：那是手机的身份证，工具不该持有它；
 * 而“同机的另一个进程”需要一个单独的信任口径：**回环地址 + 能读到这个 0600 文件**。
 * 少了第二件，任何能连到这个端口的人都能替他点手机。
 */
const LOCAL_BRIDGE_FILE = 'local-bridge.json'

function localBridgePath(): string {
  return join(app.getPath('userData'), 'remote', LOCAL_BRIDGE_FILE)
}

function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'localhost'
}

/** pi RPC 的图片块：{ type:'image', data: base64, mimeType } */export interface RemoteImageInput {
  type: 'image'
  data: string
  mimeType: string
}

export interface RemoteBackend {
  verify(token: string, name?: string): Promise<RemoteDeviceInfo | undefined>
  pair(
    code: string,
    name: string,
    clientId?: string
  ): Promise<{ device: RemoteDeviceInfo; token: string } | null>
  panes(): RemotePaneInfo[]
  library(): Promise<RemoteLibrary>
  /** 打开已有会话，返回桌面端 paneId */
  openSession(input: { file: string; cwd: string; title?: string }): Promise<string>
  /** 在指定项目里新建对话，返回桌面端 paneId */
  newSession(projectId: string): Promise<string>
  /** 关掉桌面端一个打开中的对话（只关窗口，不动会话记录） */
  closePane(paneId: string): Promise<RemoteUiResult>
  /** 让桌面端重新加载这个对话（重启它的 pi 进程） */
  reloadPane(paneId: string): Promise<RemoteUiResult>
  messages(paneId: string): Promise<RemoteMessage[]>
  live(paneId: string): {
    text: string
    thinking: string
    tools: { id: string; name: string; status?: string }[]
    streaming: boolean
    /** 生成中的 token 速率（tok/s）；空闲时为 0 */
    speeds?: { decode: number; prefill: number }
  }
  /** 上下文占用（tokens / contextWindow / percent），手机端那行小字用 */
  contextStats(paneId: string): Promise<{ tokens: number; contextWindow: number; percent: number }>
  /**
   * 投递一条消息。返回值说明它实际怎么进去的：
   * - `direct`：pi 当时空闲，直接开新一轮
   * - `steer`：在生成中、按插话排在当前工具批次之后
   * - `followUp`：排不进插话，退化为等这一轮跑完再发
   */
  prompt(
    paneId: string,
    text: string,
    images: RemoteImageInput[],
    options?: { interrupt?: boolean; queue?: boolean }
  ): Promise<'direct' | 'steer' | 'followUp'>
  abort(paneId: string): Promise<void>
  respondUi(paneId: string, payload: PiRecord): void
  /** 按文件名取回手机端图片（内容寻址，只在本机磁盘内） */
  image(name: string): { file: string; mime: string } | undefined
  /**
   * 消息正文里 `![](E:\shots\a.png)` 这类本地图片：只放行位图扩展名，
   * 其它一律拒绝。手机拿到的是 `/api/local-image?p=<绝对路径>`。
   */
  localImage(path: string): { file: string; mime: string; size: number } | undefined
  /** 手机端被授予的权限：manage 管理面、files 文件面、terminal 执行面 */
  can(scope: 'manage' | 'files' | 'terminal'): boolean

  // —— 第一批：管理面 ——
  usage(days: number): Promise<RemoteUsage>
  renameSession(input: { file: string; name: string; paneId?: string }): Promise<void>
  deleteSession(file: string): Promise<void>
  forkSession(input: {
    file: string
    role: 'user' | 'assistant'
    timestamp: number
    text?: string
  }): Promise<{ file: string; title: string }>
  models(): Promise<RemoteModels>
  selectModel(paneId: string, key: string): Promise<void>
  selectThinking(paneId: string, level: string): Promise<void>
  capabilities(projectPath: string): Promise<RemoteCapabilities>
  setCapability(input: {
    kind: RemoteCapabilityKind
    id: string
    scope: 'user' | 'project'
    enabled: boolean
    projectPath: string
  }): Promise<RemoteCapabilities>
  settings(): Promise<RemoteSettings>
  updateSettings(patch: Partial<RemoteSettings>): Promise<RemoteSettings>

  // —— 项目：手机自己绑定磁盘文件夹 ——
  /** 逐级浏览磁盘目录（只列文件夹），用于「绑定磁盘文件夹」 */
  dirs(path: string): Promise<RemoteDirListing>
  /** 在当前目录下新建一个文件夹（绑定项目时顺手建目录用） */
  makeDir(path: string, name: string): Promise<RemoteDirListing>
  /** 把一个已存在的磁盘文件夹登记成项目（已在项目列表里就复用） */
  createProject(input: { path: string; name?: string }): Promise<RemoteProjectInfo>

  // —— 第二批：项目面（文件） ——
  listFiles(path: string): Promise<RemoteFileList>
  readFile(path: string): Promise<RemoteFileContent>
  writeFile(path: string, content: string): Promise<RemoteFileContent>
  makeDirectory(path: string): Promise<void>
  renameEntry(path: string, name: string): Promise<RemoteFileList>
  deleteEntry(path: string): Promise<void>
  downloadInfo(path: string): Promise<{ file: string; name: string; mime: string; size: number }>
  saveUpload(dir: string, name: string, data: Buffer): Promise<RemoteFileEntry>

  // —— 第三批：执行面（终端） ——
  terminalState(since?: number): Promise<TerminalState>
  terminalRun(line: string): Promise<TerminalState>
  terminalStop(): Promise<TerminalState>
  terminalClear(): void

  touch(deviceId: string): Promise<void>
}

interface Client {
  res: ServerResponse
  deviceId: string
  /** 只给本机控制器列设备时用人话名字用；不参与鉴权 */
  name?: string
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return out
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  })
  res.end(body)
}

/** 图片二进制直出：只给位图、禁止嗅探、不允许被当成 HTML 执行 */function sendImage(res: ServerResponse, file: string, mime: string, cache: string): void {
  res.writeHead(200, {
    'content-type': mime,
    'cache-control': cache,
    'content-security-policy': "default-src 'none'",
    'content-disposition': 'inline',
    'x-content-type-options': 'nosniff'
  })
  createReadStream(file)
    .on('error', () => {
      if (!res.writableEnded) res.end()
    })
    .pipe(res)
}

/** 校验手机端传来的图片：只认位图，单张与总量都有上限，避免一条请求把内存打满 */
function parseImages(raw: unknown): { images: RemoteImageInput[]; error?: string } {
  if (raw == null) return { images: [] }
  if (!Array.isArray(raw)) return { images: [], error: '图片格式不正确' }
  if (raw.length > MAX_IMAGES) return { images: [], error: `一次最多发送 ${MAX_IMAGES} 张图片` }
  const images: RemoteImageInput[] = []
  let total = 0
  for (const item of raw) {
    const record = (item && typeof item === 'object' ? item : {}) as PiRecord
    const mimeType = imageMime(record.mimeType)
    const data = String(record.data ?? '')
      .replace(/^data:[^;]+;base64,/u, '')
      .replace(/\s+/gu, '')
    if (!mimeType || !data) return { images: [], error: '图片格式不支持，请用 JPG / PNG / WebP / GIF' }
    if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) return { images: [], error: '图片数据不完整' }
    const bytes = Buffer.byteLength(data, 'base64')
    if (bytes > MAX_IMAGE_BYTES) return { images: [], error: '单张图片不能超过 8MB' }
    total += bytes
    if (total > MAX_IMAGES_TOTAL) return { images: [], error: '图片总大小不能超过 16MB' }
    images.push({ type: 'image', data, mimeType })
  }
  return { images }
}

function uaDeviceName(userAgent: string | undefined): string {
  const ua = String(userAgent ?? '')
  if (!ua) return '手机'
  if (/iPhone|iPod/u.test(ua)) return 'iPhone'
  if (/iPad/u.test(ua)) return 'iPad'
  if (/HarmonyOS|OpenHarmony/iu.test(ua)) return '鸿蒙'
  if (/Android/iu.test(ua)) return 'Android'
  if (/Windows/u.test(ua)) return 'Windows'
  if (/Macintosh|Mac OS X/u.test(ua)) return 'Mac'
  if (/Linux/u.test(ua)) return 'Linux'
  return '手机'
}

/** 手机每次请求都带 x-device-name，用于纠正旧记录里的名字（如 Linux aarch64） */
function headerDeviceName(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw) return ''
  try {
    return decodeURIComponent(raw).replace(/[\u0000-\u001f]/gu, '').trim().slice(0, 40)
  } catch {
    return ''
  }
}

function readBody(req: IncomingMessage, limit = MAX_JSON_BODY): Promise<PiRecord> {
  return new Promise((resolve, reject) => {
    let size = 0
    let overflow = false
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      if (overflow) return
      size += chunk.length
      if (size > limit) {
        // 不立刻 destroy：让上层还能把 413 写回去，只是不再继续占内存
        overflow = true
        chunks.length = 0
        reject(new Error('请求体过大'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (overflow) return
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' ? (parsed as PiRecord) : {})
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** 上传走原始字节：multipart 解析没必要，文件名用查询参数带过来 */
function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0
    let overflow = false
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      if (overflow) return
      size += chunk.length
      if (size > limit) {
        overflow = true
        chunks.length = 0
        reject(new Error('文件超过上限'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (overflow) return
      resolve(Buffer.concat(chunks))
    })
    req.on('error', reject)
  })
}

/**
 * 手机接入的 HTTP 层：只监听回环地址，公网可达性交给隧道。
 * 接口是白名单式的，手机永远拿不到通用的 pi RPC 通道。
 */
export class RemoteServer {
  private server: Server | null = null
  private clients = new Set<Client>()
  private heartbeat: NodeJS.Timeout | null = null
  private attempts = new Map<string, { count: number; resetAt: number }>()
  private promptHits = new Map<string, { count: number; resetAt: number }>()
  /** 打开会话/新建对话会拉起 pi 进程，限制频率避免误触 */
  private openHits = new Map<string, { count: number; resetAt: number }>()
  /** 本地图片直出会读磁盘，一屏消息里的图不能无上限刷 */
  private imageHits = new Map<string, { count: number; resetAt: number }>()
  /** 管理面写操作（改名/删会话/换模型/开关能力/改设置）按设备限流 */
  private manageHits = new Map<string, { count: number; resetAt: number }>()
  /** 正在等的设备指令回执。超时与设备断开都要清（否则手机迟到的回执会把下一条解掉） */
  private pendingCmd = new Map<string, { resolve: (r: DeviceCmdResult) => void; timer: NodeJS.Timeout; deviceId: string }>()
  private localToken = randomUUID()
  /** 文件面：翻目录会连续触发，给得比管理面宽一些，但仍要防脚本狂刷 */
  private fileHits = new Map<string, { count: number; resetAt: number }>()
  /** 终端面：手机端 800ms 轮询一次，按分钟给额度 */
  private termHits = new Map<string, { count: number; resetAt: number }>()

  constructor(private backend: RemoteBackend) {}

  get port(): number {
    const address = this.server?.address()
    return address && typeof address === 'object' ? address.port : 0
  }

  get connections(): number {
    return this.clients.size
  }

  async start(port: number, host = '127.0.0.1'): Promise<number> {
    if (this.server) return this.port
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 500, { error: error instanceof Error ? error.message : '服务器内部错误' })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    // 带上端口写一枚本地可读的令牌：电脑上的工具/脚本靠它驱动手机（只认回环来源）。
    // 写失败不影响手机接入本身，所以不外报：最多就是本机控制用不了。
    await mkdir(join(app.getPath('userData'), 'remote'), { recursive: true }).catch(() => {})
    await writeFile(
      localBridgePath(),
      JSON.stringify({ port: this.port, token: this.localToken, pid: process.pid, at: new Date().toISOString() }, null, 2),
      { mode: 0o600, encoding: 'utf8' }
    ).catch(() => {})
    this.heartbeat = setInterval(() => {
      for (const client of [...this.clients]) {
        try {
          client.res.write(': ping\n\n')
        } catch {
          this.clients.delete(client)
        }
      }
    }, 15_000)
    return this.port
  }

  async stop(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    for (const client of this.clients) {
      try {
        client.res.end()
      } catch {
        // already closed
      }
    }
    this.clients.clear()
    for (const [id, pending] of [...this.pendingCmd]) {
      clearTimeout(pending.timer)
      this.pendingCmd.delete(id)
      pending.resolve({ id, ok: false, error: '服务已关闭，这条指令没有执行（或结果没回来）' })
    }
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => server.close(() => resolve()))
    // 端口会被下一个进程复用，留下的旧令牌只会让本机控制器连到一个错的口。只删自己写的那份。
    const mine = await readFile(localBridgePath(), 'utf8').catch(() => '')
    if (mine.includes(this.localToken)) await rm(localBridgePath(), { force: true }).catch(() => {})
  }

  closeDevice(deviceId: string): void {
    for (const client of [...this.clients]) {
      if (client.deviceId !== deviceId) continue
      this.clients.delete(client)
      try {
        client.res.end()
      } catch {
        // ignore
      }
    }
    // 正等的指令一次作废：不能等满超时再报“手机没回话”，那会把人引向错的地方（它已经确定不在了）
    for (const [id, pending] of [...this.pendingCmd]) {
      if (pending.deviceId !== deviceId) continue
      clearTimeout(pending.timer)
      this.pendingCmd.delete(id)
      pending.resolve({ id, ok: false, error: '手机断开了，这条指令没有执行（或结果没回来）' })
    }
  }

  /** 本机控制器的两个入口。不靠设备 token，靠「回环 + 本地令牌文件」 */
  private async handleLocal(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (!isLoopback(req.socket.remoteAddress ?? '')) {
      sendJson(res, 403, { error: '这个入口只接受本机（回环地址）的请求' })
      return
    }
    if (!this.localToken || this.tokenOf(req) !== this.localToken) {
      sendJson(res, 401, { error: `本机令牌不对（读 ${localBridgePath()} 里的 token）` })
      return
    }
    if (path === '/api/local/devices') {
      sendJson(res, 200, { devices: this.onlineDevices() })
      return
    }
    const body = await readBody(req).catch(() => ({}) as Record<string, unknown>)
    const action = String(body.action ?? '') as DeviceCmdAction
    if (!DEVICE_CMDS.has(action)) {
      sendJson(res, 400, { error: `不支持的动作：${action || '（空）'}。能用：${[...DEVICE_CMDS].join(' / ')}` })
      return
    }
    if (this.limited(this.manageHits, 'local', 30, 60_000)) {
      sendJson(res, 429, { error: '指令太密了，等一下再发' })
      return
    }
    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 15_000, 2_000), 60_000)
    const args = (body.args && typeof body.args === 'object' ? body.args : {}) as DeviceCmdArgs
    const result = await this.sendDeviceCmd(String(body.deviceId ?? ''), action, args, timeoutMs)
    // 失败也回 200：这是“做成了但没有结果”，不是 HTTP 层面的错；工具那边看 ok 字段
    sendJson(res, 200, result)
  }

  /** 现在真的连着哪些设备（本机控制器用得上：它不知道也不该知道配对列表） */
  private onlineDevices(): LocalDeviceEntry[] {
    const seen = new Map<string, string>()
    for (const client of this.clients) {
      if (client.deviceId) seen.set(client.deviceId, client.name ?? '')
    }
    return [...seen].map(([id, name]) => ({ id, name }))
  }

  /** 没指定设备时只在“就一台”时才代选；两台以上要明说，不能默默挑一台替他点 */
  private pickDevice(deviceId: string): string {
    const online = this.onlineDevices()
    if (deviceId) return online.some((d) => d.id === deviceId) ? deviceId : ''
    return online.length === 1 ? online[0].id : ''
  }

  /**
   * 往一条指令下一条设备指令并等回执。没有连着的设备就**当场失败**（不排队、不假装成功）：
   * 「手机没连上」与「手机执行失败」是两件事，混起来会让人去查错的地方。
   */
  sendDeviceCmd(deviceId: string, action: DeviceCmdAction, args: DeviceCmdArgs, timeoutMs: number): Promise<DeviceCmdResult> {
    const target = this.pickDevice(deviceId)
    if (!target) {
      const online = this.onlineDevices()
      const why = online.length
        ? deviceId
          ? '这台设备现在没有可用的事件流（当前有流的：' + online.map((d) => d.name || d.id).join('、') + '）'
          : `连着 ${online.length} 台，要指定 deviceId`
        : // 别写成“开着 App 并完成配对才会有”：那句把我带错过一次（00:30）——他正是开着 App 且已配对。
          // 真实前提是一条活着的事件流；**能同步不等于能被驱动**（轮询也能让界面同步）。
          '现在没有任何手机有可用的事件流，所以递不进指令。注意：开着 App + 已配对还不够，界面能同步也不代表能被驱动；把手机上的 App 切到前台，或开着“远程浮窗”。'
      return Promise.resolve({ ok: false, error: why })
    }
    const id = `dc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCmd.delete(id)
        resolve({ id, ok: false, error: `手机在 ${Math.round(timeoutMs / 1000)} 秒内没回话（可重试；需要屏幕亮着的动作在息屏时本来就不生效）` })
      }, timeoutMs)
      this.pendingCmd.set(id, { resolve, timer, deviceId: target })
      this.broadcast('device-cmd', { id, action, args } satisfies DeviceCmdPush, target)
    })
  }

  broadcast(event: string, data: unknown, deviceId?: string): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const client of this.clients) {
      if (deviceId && client.deviceId !== deviceId) continue
      try {
        client.res.write(payload)
      } catch {
        this.clients.delete(client)
      }
    }
  }

  private tokenOf(req: IncomingMessage): string {
    const header = req.headers.authorization
    if (header?.startsWith('Bearer ')) return header.slice(7).trim()
    return parseCookies(req.headers.cookie)[COOKIE] ?? ''
  }

  /** 手机端被授予的权限：随状态一起下发，让「我的」页能显示并锁掉没开的入口 */
  private granted(): { manage: boolean; files: boolean; terminal: boolean } {
    return {
      manage: this.backend.can('manage'),
      files: this.backend.can('files'),
      terminal: this.backend.can('terminal')
    }
  }

  private secure(req: IncomingMessage): boolean {
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim()
    return proto === 'https'
  }

  /** 换新配对码时清掉失败计数：别人刷满次数也锁不住你，点一下「换新码」就能重来 */
  resetPairAttempts(): void {
    this.attempts.clear()
  }

  private limited(map: Map<string, { count: number; resetAt: number }>, key: string, max: number, windowMs: number): boolean {
    const now = Date.now()
    const entry = map.get(key)
    if (!entry || entry.resetAt < now) {
      map.set(key, { count: 1, resetAt: now + windowMs })
      return false
    }
    entry.count += 1
    return entry.count > max
  }

  /**
   * 手机端「检查更新」：电脑端版本 + 当前对外提供的那份 apk 的版本。
   * apk 从哪来见 `apkStore.ts`（下载过的优先，没有才用安装包里那份），
   * 所以手机更新不必重装桌面端。apk 的 versionCode/versionName 由
   * `scripts/build-apk.mjs` 构建时写进同名 `.json`，服务端不解析 apk（没有 aapt），只读这份元数据。
   * 两处都没有时 `app` 为 null，手机端据此提示「电脑上还没打包手机 App」。
   */
  private async updateInfo(rawCode: string | null): Promise<{
    desktop: string
    app: { versionName: string; versionCode: number; size: number; builtAt: number; url: string } | null
    hasUpdate: boolean
  }> {
    const found = await readApkInfo()
    const info = found
      ? {
          versionName: found.versionName,
          versionCode: found.versionCode,
          size: found.size,
          builtAt: found.builtAt,
          url: '/app.apk'
        }
      : null
    const local = Number(rawCode ?? '')
    const known = rawCode !== null && rawCode.trim() !== '' && Number.isFinite(local) && local > 0
    return {
      desktop: app.getVersion(),
      app: info,
      // 只有拿到本机 versionCode 才谈得上「有没有新版」；网页端不带 code，只展示版本
      hasUpdate: !!info && known && info.versionCode > local
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    const ip = req.socket.remoteAddress ?? 'unknown'

    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')

    if (path === '/health') {
      // 只回一个 ok：公网端口谁都能访问，别主动告诉扫描器这是哪个应用
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/' || path === '/index.html') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy':
          "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-frame-options': 'DENY'
      })
      res.end(mobileHtml)
      return
    }

    if (path === '/manifest.webmanifest') {
      res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8' })
      res.end(
        JSON.stringify({
          name: 'Pi Studio Remote',
          short_name: 'Pi Remote',
          start_url: '/',
          display: 'standalone',
          background_color: '#fbfbfc',
          theme_color: '#fbfbfc',
          icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }]
        })
      )
      return
    }

    if (path === '/icon.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' })
      res.end(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1f2430"/><path d="M20 46V18h9a9 9 0 0 1 0 18h-9" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="44" cy="42" r="3.5" fill="#8b7cf6"/></svg>'
      )
      return
    }

    if (path === '/app.apk') {
      // 手机还没配对时也要能装 App，所以这个路由不要求 cookie
      const file = await apkFile()
      const info = file ? await stat(file).catch(() => null) : null
      if (!file || !info?.isFile()) {
        sendJson(res, 404, { error: '电脑上还没有手机安装包：在「设置 → 手机接入」里点一次检查更新' })
        return
      }
      res.writeHead(200, {
        'content-type': 'application/vnd.android.package-archive',
        'content-length': String(info.size),
        'content-disposition': 'attachment; filename="PiRemote.apk"',
        'cache-control': 'no-cache'
      })
      createReadStream(file).pipe(res)
      return
    }

    if (path === '/api/pair' && req.method === 'POST') {
      // 8 位码 + 每 10 分钟 10 次，长期暴露也撞不出来
      if (this.limited(this.attempts, ip, 10, 10 * 60_000)) {
        sendJson(res, 429, { error: '尝试次数过多，请 10 分钟后再试' })
        return
      }
      const body = await readBody(req)
      const code = String(body.code ?? '').trim()
      const name = String(body.name ?? '').trim().slice(0, 40) || uaDeviceName(req.headers['user-agent'])
      const clientId = String(body.clientId ?? '').slice(0, 64)
      if (!/^\d{6,8}$/u.test(code)) {
        sendJson(res, 400, { error: '请输入配对码' })
        return
      }
      const result = await this.backend.pair(code, name, clientId)
      if (!result) {
        sendJson(res, 401, { error: '配对码不正确或已过期' })
        return
      }
      const cookie = [
        `${COOKIE}=${encodeURIComponent(result.token)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        'Max-Age=315360000',
        this.secure(req) ? 'Secure' : ''
      ]
        .filter(Boolean)
        .join('; ')
      res.setHeader('set-cookie', cookie)
      sendJson(res, 200, { device: result.device })
      return
    }

    // ——— 本机控制器（电脑上的 pi 工具/脚本驱动手机）———
    // 放在设备鉴权**之前**：它不是设备，不带设备 token。单独一个入口，不挤进普通路由，
    // 否则很容易不小心把“本机的另一个进程”当成一个有管理权限的手机。
    if (path === '/api/local/devices' || path === '/api/local/device-cmd') {
      await this.handleLocal(req, res, path)
      return
    }

    const token = this.tokenOf(req)
    const device = token ? await this.backend.verify(token, headerDeviceName(req.headers['x-device-name'])) : undefined
    if (!device) {
      if (path.startsWith('/api/')) sendJson(res, 401, { error: '设备未配对或已被移除' })
      else {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Not found')
      }
      return
    }
    void this.backend.touch(device.id)

    // 图片按内容寻址直出，/api/messages 里只放这个路径
    if (path.startsWith('/api/image/') && req.method === 'GET') {
      let name = ''
      try {
        name = decodeURIComponent(path.slice('/api/image/'.length))
      } catch {
        name = ''
      }
      const hit = name ? this.backend.image(name) : undefined
      if (!hit) {
        sendJson(res, 404, { error: '图片不存在' })
        return
      }
      sendImage(res, hit.file, hit.mime, 'private, max-age=31536000, immutable')
      return
    }

    // 模型正文里引用的本机图片：手机端把绝对路径编码进 p，由主进程读盘直出
    if (path === '/api/local-image' && req.method === 'GET') {
      // 滚动浏览一屏消息会连续触发多张图，给 300 张/分钟的上限
      if (this.limited(this.imageHits, device.id, 300, 60_000)) {
        sendJson(res, 429, { error: '图片请求过于频繁' })
        return
      }
      const hit = this.backend.localImage(url.searchParams.get('p') ?? '')
      if (!hit || hit.size > MAX_LOCAL_IMAGE_BYTES) {
        sendJson(res, 404, { error: '图片不存在' })
        return
      }
      // 本地文件可能被同名覆盖，不做长缓存
      sendImage(res, hit.file, hit.mime, 'private, max-age=60')
      return
    }

    if (path === '/api/state') {
      sendJson(res, 200, {
        device: { id: device.id, name: device.name },
        panes: this.backend.panes(),
        permissions: this.granted(),
        serverTime: Date.now()
      })
      return
    }

    // 手机端「检查更新」：已配对的设备才能问，避免地址被扫到就知道版本
    if (path === '/api/update' && req.method === 'GET') {
      sendJson(res, 200, await this.updateInfo(url.searchParams.get('code')))
      return
    }

    if (path === '/api/library') {
      try {
        sendJson(res, 200, await this.backend.library())
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : '读取会话列表失败' })
      }
      return
    }

    // ——— 第一批：管理面。写操作统一先过 manage 权限，读操作不设门槛 ———
    if (path === '/api/usage' && req.method === 'GET') {
      const days = Math.min(180, Math.max(1, Number(url.searchParams.get('days') ?? 30) || 30))
      try {
        sendJson(res, 200, await this.backend.usage(days))
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : '统计失败' })
      }
      return
    }

    if (path === '/api/models' && req.method === 'GET') {
      try {
        sendJson(res, 200, await this.backend.models())
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : '读取模型失败' })
      }
      return
    }

    if (path === '/api/context-stats' && req.method === 'GET') {
      try {
        sendJson(res, 200, await this.backend.contextStats(url.searchParams.get('paneId') ?? ''))
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : '读取上下文占用失败' })
      }
      return
    }

    if (path === '/api/capabilities' && req.method === 'GET') {
      try {
        sendJson(res, 200, await this.backend.capabilities(url.searchParams.get('projectPath') ?? ''))
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : '读取能力列表失败' })
      }
      return
    }

    if (path === '/api/settings' && req.method === 'GET') {
      sendJson(res, 200, await this.backend.settings())
      return
    }

    if (req.method === 'POST' && MANAGE_ROUTES.has(path)) {
      if (!this.backend.can('manage')) {
        sendJson(res, 403, { error: '手机没有管理权限：请在电脑上打开 设置 → 手机接入 → 手机权限' })
        return
      }
      if (this.limited(this.manageHits, device.id, 60, 60_000)) {
        sendJson(res, 429, { error: '操作过于频繁，请稍后再试' })
        return
      }
      const body = await readBody(req).catch(() => ({}) as Record<string, unknown>)
      try {
        if (path === '/api/session/rename') {
          const file = String(body.file ?? '').trim()
          const name = String(body.name ?? '').trim().slice(0, 120)
          if (!file || !name) {
            sendJson(res, 400, { error: '会话与名称都不能为空' })
            return
          }
          await this.backend.renameSession({
            file,
            name,
            paneId: typeof body.paneId === 'string' ? body.paneId : undefined
          })
          sendJson(res, 200, { ok: true })
          return
        }
        if (path === '/api/session/delete') {
          const file = String(body.file ?? '').trim()
          if (!file) {
            sendJson(res, 400, { error: '缺少会话文件' })
            return
          }
          await this.backend.deleteSession(file)
          sendJson(res, 200, { ok: true })
          return
        }
        if (path === '/api/pane/close') {
          const paneId = String(body.paneId ?? '').trim()
          if (!paneId) {
            sendJson(res, 400, { error: '缺少对话 id' })
            return
          }
          const result = await this.backend.closePane(paneId)
          if (!result.ok) {
            sendJson(res, 409, { error: result.error || '电脑上没有关掉这个对话' })
            return
          }
          sendJson(res, 200, { ok: true })
          return
        }
        if (path === '/api/pane/reload') {
          const paneId = String(body.paneId ?? '').trim()
          if (!paneId) {
            sendJson(res, 400, { error: '缺少对话 id' })
            return
          }
          try {
            const result = await this.backend.reloadPane(paneId)
            if (!result.ok) {
              sendJson(res, 409, { error: result.error || '电脑上没有重新加载这个对话' })
              return
            }
            sendJson(res, 200, { ok: true })
          } catch (e) {
            // 生成中拒绝这类"不能做"要说清楚原因，别回 500 让用户以为电脑坏了
            sendJson(res, 409, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }
        if (path === '/api/dir/mkdir') {
          const dir = String(body.path ?? '').trim()
          const name = String(body.name ?? '').trim()
          if (!dir || !name) {
            sendJson(res, 400, { error: '缺少目录或名称' })
            return
          }
          sendJson(res, 200, await this.backend.makeDir(dir, name))
          return
        }
        if (path === '/api/project/create') {
          const target = String(body.path ?? '').trim()
          if (!target) {
            sendJson(res, 400, { error: '缺少文件夹路径' })
            return
          }
          sendJson(
            res,
            200,
            await this.backend.createProject({
              path: target,
              name: typeof body.name === 'string' ? body.name : undefined
            })
          )
          return
        }
        if (path === '/api/session/fork') {
          const file = String(body.file ?? '').trim()
          const role = body.role === 'assistant' ? 'assistant' : 'user'
          const timestamp = Number(body.timestamp)
          if (!file || !Number.isFinite(timestamp)) {
            sendJson(res, 400, { error: '分叉参数不完整' })
            return
          }
          const result = await this.backend.forkSession({
            file,
            role,
            timestamp,
            text: typeof body.text === 'string' ? body.text : undefined
          })
          sendJson(res, 200, { ok: true, ...result })
          return
        }
        if (path === '/api/pane-model') {
          const paneId = String(body.paneId ?? '')
          const key = String(body.model ?? '')
          if (!paneId) {
            sendJson(res, 400, { error: '缺少会话 id' })
            return
          }
          if (key) {
            await this.backend.selectModel(paneId, key)
          } else {
            await this.backend.selectThinking(paneId, String(body.thinking ?? ''))
          }
          sendJson(res, 200, { ok: true })
          return
        }
        if (path === '/api/capability') {
          const kind = String(body.kind ?? '') as RemoteCapabilityKind
          if (!['skill', 'plugin', 'mcp', 'tool'].includes(kind) || typeof body.id !== 'string' || !body.id) {
            sendJson(res, 400, { error: '能力参数不完整' })
            return
          }
          sendJson(
            res,
            200,
            await this.backend.setCapability({
              kind,
              id: body.id,
              scope: body.scope === 'project' ? 'project' : 'user',
              enabled: body.enabled !== false,
              projectPath: String(body.projectPath ?? '')
            })
          )
          return
        }
        if (path === '/api/settings') {
          sendJson(res, 200, await this.backend.updateSettings(body as Partial<RemoteSettings>))
          return
        }
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '操作失败' })
        return
      }
    }

    // 设备指令的回执。只认「这台设备发出的、而且我正在等这个 id」：
    // 不然一台能替另一台回答，或者一个迟到的旧回执把新的等待解掉。
    if (path === '/api/device-result' && req.method === 'POST') {
      // 这一条要放宽：它是唯一会带图的回执（`shot` 的 base64 一张就上百 KB），256KB 的默认上限会把“做成了”变成“没回话”
      const body = await readBody(req, MAX_JSON_BODY * 8)
      const id = String(body.id ?? '')
      const pending = this.pendingCmd.get(id)
      if (!pending || pending.deviceId !== device.id) {
        // 还是回 200：超时之后才送达的回执不是手机的错，让它报错只会污染手机端日志
        sendJson(res, 200, { ok: true, ignored: true })
        return
      }
      clearTimeout(pending.timer)
      this.pendingCmd.delete(id)
      const result: DeviceCmdResult = { id, ok: body.ok === true }
      if (typeof body.output === 'string') result.output = body.output.slice(0, 60_000)
      // 图另算一份上限（与手机端 `DeviceCmd.MAX_IMG` 对得上）：不要把它当成日志去截
      if (typeof body.image === 'string') result.image = body.image.slice(0, 1_000_000)
      if (typeof body.error === 'string') result.error = body.error.slice(0, 2_000)
      if (body.needsRoot === true) result.needsRoot = true
      pending.resolve(result)
      sendJson(res, 200, { ok: true })
      return
    }

    // ——— 手机主动上报的诊断（异常退出/ANR/最近日志）———
    // 不进 MANAGE_ROUTES：它不碰桌面状态，只往自己的目录写一份文件；
    // 但必须走鉴权（上面已 verify），否则任何拿到端口的人都能往里堆东西。
    if (path === '/api/device-report' && req.method === 'POST') {
      const body = await readBody(req)
      const saved = await saveDeviceReport({ id: device.id, name: device.name }, body.report ?? body)
      if ('error' in saved) {
        sendJson(res, 400, { error: saved.error })
      } else {
        sendJson(res, 200, { ok: true, file: saved.file, bytes: saved.bytes })
      }
      return
    }

    // ——— 绑定磁盘文件夹：只列文件夹名，归管理权限，读也不放行 ———
    if (path === '/api/dirs' && req.method === 'GET') {
      if (!this.backend.can('manage')) {
        sendJson(res, 403, { error: '手机没有管理权限：请在电脑上打开 设置 → 手机接入 → 手机权限' })
        return
      }
      if (this.limited(this.manageHits, device.id, 120, 60_000)) {
        sendJson(res, 429, { error: '操作过于频繁，请稍后再试' })
        return
      }
      try {
        sendJson(res, 200, await this.backend.dirs(url.searchParams.get('path') ?? ''))
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '读不到这个目录' })
      }
      return
    }

    // ——— 第二批：项目面。文件读写一律要 files 权限，读也不放行 ———
    if (path === '/api/files' || path.startsWith('/api/file')) {
      if (!this.backend.can('files')) {
        sendJson(res, 403, { error: '手机没有文件权限：请在电脑上打开 设置 → 手机接入 → 手机权限' })
        return
      }
      if (this.limited(this.fileHits, device.id, 240, 60_000)) {
        sendJson(res, 429, { error: '文件操作过于频繁，请稍后再试' })
        return
      }
      try {
        if (path === '/api/files' && req.method === 'GET') {
          sendJson(res, 200, await this.backend.listFiles(url.searchParams.get('path') ?? ''))
          return
        }
        if (path === '/api/file' && req.method === 'GET') {
          sendJson(res, 200, await this.backend.readFile(url.searchParams.get('path') ?? ''))
          return
        }
        // 下载直出字节流，不套 JSON：手机点一下就能交给浏览器/下载目录
        if (path === '/api/file/download' && req.method === 'GET') {
          const hit = await this.backend.downloadInfo(url.searchParams.get('path') ?? '')
          res.writeHead(200, {
            'content-type': hit.mime,
            'content-length': String(hit.size),
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(hit.name)}`,
            'cache-control': 'no-store'
          })
          createReadStream(hit.file).pipe(res)
          return
        }
        if (path === '/api/file/upload' && req.method === 'POST') {
          const dir = url.searchParams.get('dir') ?? ''
          const name = url.searchParams.get('name') ?? ''
          if (!dir || !name) {
            sendJson(res, 400, { error: '上传需要目录和文件名' })
            return
          }
          const data = await readRaw(req, MAX_UPLOAD_BYTES)
          sendJson(res, 200, await this.backend.saveUpload(dir, name, data))
          return
        }
        if (req.method === 'POST') {
          const body = await readBody(req).catch(() => ({}) as Record<string, unknown>)
          const target = String(body.path ?? '').trim()
          if (path === '/api/file') {
            sendJson(res, 200, await this.backend.writeFile(target, String(body.content ?? '')))
            return
          }
          if (path === '/api/file/mkdir') {
            await this.backend.makeDirectory(target)
            sendJson(res, 200, { ok: true })
            return
          }
          if (path === '/api/file/rename') {
            sendJson(res, 200, await this.backend.renameEntry(target, String(body.name ?? '')))
            return
          }
          if (path === '/api/file/delete') {
            await this.backend.deleteEntry(target)
            sendJson(res, 200, { ok: true })
            return
          }
        }
        sendJson(res, 404, { error: '不支持的文件操作' })
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '文件操作失败' })
      }
      return
    }

    // ——— 第三批：执行面。终端权限默认关，只能在电脑上打开 ———
    if (path === '/api/terminal' || path.startsWith('/api/terminal/')) {
      if (!this.backend.can('terminal')) {
        sendJson(res, 403, { error: '手机没有终端权限：请在电脑上打开 设置 → 手机接入 → 手机权限' })
        return
      }
      if (this.limited(this.termHits, device.id, 240, 60_000)) {
        sendJson(res, 429, { error: '终端请求过于频繁，请稍后再试' })
        return
      }
      try {
        if (path === '/api/terminal' && req.method === 'GET') {
          const since = Number(url.searchParams.get('since'))
          sendJson(res, 200, await this.backend.terminalState(Number.isFinite(since) ? since : undefined))
          return
        }
        if (req.method === 'POST') {
          const body = await readBody(req).catch(() => ({}) as Record<string, unknown>)
          if (path === '/api/terminal/run') {
            const line = String(body.line ?? '')
            if (line.length > 4000) {
              sendJson(res, 400, { error: '命令太长' })
              return
            }
            sendJson(res, 200, await this.backend.terminalRun(line))
            return
          }
          if (path === '/api/terminal/stop') {
            sendJson(res, 200, await this.backend.terminalStop())
            return
          }
          if (path === '/api/terminal/clear') {
            this.backend.terminalClear()
            sendJson(res, 200, await this.backend.terminalState())
            return
          }
        }
        sendJson(res, 404, { error: '不支持的终端操作' })
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '终端操作失败' })
      }
      return
    }

    if (path === '/api/open' && req.method === 'POST') {
      if (this.limited(this.openHits, device.id, 20, 60_000)) {
        sendJson(res, 429, { error: '操作过于频繁，请稍后再试' })
        return
      }
      const body = await readBody(req)
      const file = String(body.file ?? '').trim()
      const cwd = String(body.cwd ?? '').trim()
      const title = String(body.title ?? '').trim().slice(0, 120)
      if (!file || !cwd || file.length > 1024 || cwd.length > 1024 || !file.toLowerCase().endsWith('.jsonl')) {
        sendJson(res, 400, { error: '会话参数不完整' })
        return
      }
      try {
        sendJson(res, 200, { paneId: await this.backend.openSession({ file, cwd, title }) })
      } catch (error) {
        sendJson(res, 409, { error: error instanceof Error ? error.message : '打开会话失败' })
      }
      return
    }

    if (path === '/api/new' && req.method === 'POST') {
      if (this.limited(this.openHits, device.id, 20, 60_000)) {
        sendJson(res, 429, { error: '操作过于频繁，请稍后再试' })
        return
      }
      const body = await readBody(req)
      const projectId = String(body.projectId ?? '').trim()
      if (!projectId) {
        sendJson(res, 400, { error: '请选择项目' })
        return
      }
      try {
        sendJson(res, 200, { paneId: await this.backend.newSession(projectId) })
      } catch (error) {
        sendJson(res, 409, { error: error instanceof Error ? error.message : '新建对话失败' })
      }
      return
    }

    if (path === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      })
      // 先垫一段注释，逼着隧道/中间层立即把响应头发出去，否则部分链路会攒够缓冲才回传
      res.write(`: ${' '.repeat(8192)}\n\n`)
      res.write(
        `retry: 3000\n\nevent: hello\ndata: ${JSON.stringify({
          device,
          panes: this.backend.panes(),
          permissions: this.granted()
        })}\n\n`
      )
      const client: Client = { res, deviceId: device.id, name: device.name }
      this.clients.add(client)
      req.on('close', () => this.clients.delete(client))
      return
    }

    if (path === '/api/live') {
      const paneId = url.searchParams.get('paneId') ?? ''
      sendJson(res, 200, this.backend.live(paneId))
      return
    }

    if (path === '/api/messages') {
      const paneId = url.searchParams.get('paneId') ?? ''
      try {
        const messages = await this.backend.messages(paneId)
        sendJson(res, 200, { messages })
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '读取消息失败' })
      }
      return
    }

    if (path === '/api/prompt' && req.method === 'POST') {
      if (this.limited(this.promptHits, device.id, 40, 60_000)) {
        sendJson(res, 429, { error: '发送过于频繁' })
        return
      }
      let body: PiRecord
      try {
        body = await readBody(req, MAX_PROMPT_BODY)
      } catch (error) {
        const message = error instanceof Error ? error.message : '请求体无效'
        if (message === '请求体过大') {
          sendJson(res, 413, { error: '图片太大，单张请控制在 8MB 内' })
        } else {
          sendJson(res, 400, { error: message })
        }
        return
      }
      const paneId = String(body.paneId ?? '')
      const text = String(body.text ?? '').trim()
      const parsed = parseImages(body.images)
      if (parsed.error) {
        sendJson(res, 400, { error: parsed.error })
        return
      }
      if (!text && parsed.images.length === 0) {
        sendJson(res, 400, { error: '消息不能为空' })
        return
      }
      if (text.length > 20_000) {
        sendJson(res, 400, { error: '消息过长' })
        return
      }
      try {
        // interrupt：手机上「打断这一轮、马上说下一句」，主进程先 abort 再发
        // queue：不打断，只把这条排在当前这一步之后（pi 的 steer 语义）
        const mode = await this.backend.prompt(paneId, text, parsed.images, {
          interrupt: body.interrupt === true,
          queue: body.queue === true
        })
        sendJson(res, 200, { ok: true, mode })
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : '发送失败' })
      }
      return
    }

    if (path === '/api/abort' && req.method === 'POST') {
      const body = await readBody(req)
      await this.backend.abort(String(body.paneId ?? ''))
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/ui' && req.method === 'POST') {
      const body = await readBody(req)
      const paneId = String(body.paneId ?? '')
      const id = String(body.id ?? '')
      if (!paneId || !id) {
        sendJson(res, 400, { error: '参数不完整' })
        return
      }
      const payload: PiRecord = { id }
      if (typeof body.confirmed === 'boolean') payload.confirmed = body.confirmed
      if (typeof body.cancelled === 'boolean') payload.cancelled = body.cancelled
      if (typeof body.value === 'string') payload.value = body.value.slice(0, 20_000)
      this.backend.respondUi(paneId, payload)
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/leave' && req.method === 'POST') {
      this.closeDevice(device.id)
      sendJson(res, 200, { ok: true })
      return
    }

    sendJson(res, 404, { error: 'Not found' })
  }
}
