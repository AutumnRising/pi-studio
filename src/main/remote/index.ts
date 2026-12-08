import { timingSafeEqual } from 'node:crypto'
import { randomInt } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { homedir, networkInterfaces } from 'node:os'
import { request as httpsRequest } from 'node:https'
import { basename, dirname, extname, isAbsolute, join, normalize } from 'node:path'
import { app, shell } from 'electron'
import QRCode from 'qrcode'
import type {
  AppSettings,
  PiRecord,
  RemoteCapabilities,
  RemoteCapabilityItem,
  RemoteCapabilityKind,
  RemoteConfig,
  RemoteDeviceInfo,
  RemoteDirEntry,
  RemoteDirListing,
  RemoteFileContent,
  RemoteFileEntry,
  RemoteFileList,
  RemoteLibrary,
  RemoteMessage,
  RemoteModels,
  RemotePaneInfo,
  RemotePaneModel,
  RemoteProjectInfo,
  RemoteSessionInfo,
  RemoteSettings,
  RemoteStatus,
  RemoteApkInfo,
  RemoteApkStatus,
  RemoteUiResult,
  RemoteUsage,
  SakuraAccount,
  SakuraPanel,
  SakuraTunnel
} from '@shared/types'
import type { PiManager } from '../piManager'
import { checkApkUpdate, downloadApk, readApkInfo, resetApk, type ApkInfo } from './apkStore'
import { isPathInside, piSessionsDir, userDataDir } from '../paths'
import { listCapabilities, setCapabilityEnabled, setToolEnabled } from '../capabilities'
import { appendSessionName, forkSession, usageReport } from '../sessions'
import { pruneSessionTools } from '../sessionTools'
import { DeviceStore } from './devices'
import { normalizeRemoteMessages } from './format'
import { RemoteImages } from './images'
import { PaneRegistry } from './registry'
import { RemoteTerminal } from './terminal'
import { RemoteServer, type RemoteImageInput } from './server'
import { NgrokTunnel, downloadNgrok, resolveNgrok } from './ngrok'
import {
  SakuraFrpc,
  bundledFrpc,
  downloadFrpc,
  fetchAccount,
  fetchTunnels,
  looksLikeToken,
  resolveFrpc
} from './sakura'
import { dayKey, SakuraSign } from './sakuraSign'
import {
  CloudflaredTunnel,
  downloadCloudflared,
  resolveCloudflared,
  type DownloadProgress,
  type TunnelState
} from './tunnel'

const CODE_TTL = 10 * 60_000

/**
 * 模型正文里 `![](path)` 引用的本机图片：只放行这几种扩展名。
 * SVG 带脚本，直出会给手机端带来 XSS 风险，故意不在白名单里。
 */
const LOCAL_IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

/** 下载用的 content-type：只求「浏览器点开别乱码」，未知类型退回二进制流 */
function mimeOf(file: string): string {
  const ext = extname(file).toLowerCase()
  const known: Record<string, string> = {
    ...LOCAL_IMAGE_MIME,
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.ts': 'text/plain; charset=utf-8',
    '.py': 'text/plain; charset=utf-8',
    '.log': 'text/plain; charset=utf-8',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.mp4': 'video/mp4',
    '.mp3': 'audio/mpeg'
  }
  return known[ext] ?? 'application/octet-stream'
}

/** 本机局域网 IPv4：手机与电脑同一 WiFi 时可以直接用这个地址，不依赖任何隧道 */
function lanAddresses(): string[] {  const result: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue
      if (item.address.startsWith('169.254.')) continue
      result.push(item.address)
    }
  }
  return result
}

interface RemoteDeps {
  pi: PiManager
  loadSettings: () => Promise<AppSettings>
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  send: (channel: string, payload: unknown) => void
  listProjects: () => Promise<RemoteProjectInfo[]>
  listSessions: () => Promise<RemoteSessionInfo[]>
  /** 请桌面渲染进程打开已有会话，返回 paneId */
  openSession: (input: { file: string; cwd: string; title?: string }) => Promise<RemoteUiResult>
  /** 请桌面渲染进程在指定项目里新建对话，返回 paneId */
  newSession: (projectId: string) => Promise<RemoteUiResult>
  /** 请桌面渲染进程关掉一个打开中的对话 */
  closePane: (paneId: string) => Promise<RemoteUiResult>
  /** 请桌面渲染进程把一个磁盘文件夹登记成项目（桌面侧的侧边栏也会立刻多出这一项） */
  createProject: (path: string, name?: string) => Promise<RemoteProjectInfo>
}

interface LiveState {
  text: string
  thinking: string
  /** status：模型发完这个调用就置 running，toolResult 回来再改 done / error */
  tools: { id: string; name: string; status: 'running' | 'done' | 'error' }[]
}

/**
 * 手机接入的总控：本地服务 + 配对 + 隧道 + 事件广播。
 * 所有从手机来的动作都在这里过白名单，渲染进程与 pi 的既有路径不变。
 */
export class RemoteManager {
  private server: RemoteServer
  private tunnel: CloudflaredTunnel
  private ngrok: NgrokTunnel
  private sakura: SakuraFrpc
  private sign: SakuraSign
  private registry = new PaneRegistry()
  private devices = new DeviceStore()
  private config: RemoteConfig = {
    enabled: false,
    port: 8787,
    tunnel: 'off',
    tunnelToken: '',
    fixedUrl: '',
    customUrl: '',
    listenLan: true,
    cloudflaredPath: '',
    ngrokToken: '',
    ngrokDomain: '',
    ngrokPath: '',
    sakuraToken: '',
    sakuraTunnelId: '',
    sakuraUrl: '',
    sakuraFrpcPath: '',
    sakuraSignin: false,
    sakuraSigninAt: '09:30',
    sakuraSigninLast: 0,
    sakuraSigninLastTry: 0,
    sakuraSigninResult: '',
    sakuraSigninResultDay: '',
    permissions: { manage: true, files: false, terminal: false }
  }
  /** 樱花账号信息与隧道列表，只在设置页打开时刷新，避免每轮状态推送都打 API */
  private sakuraAccount: SakuraAccount | null = null
  private sakuraTunnels: SakuraTunnel[] = []
  private sakuraError = ''
  private sakuraLoaded = false
  private code = ''
  private codeExpiresAt = 0
  private live = new Map<string, LiveState>()
  /**
   * 生成中的 token 速率（解码 / 预填充）。数据全部来自 pi 本来就发的流式事件：
   * `message_update` 的 `partial.usage.output` 是累计输出 token，`message_start` 的
   * `usage.input` 是本次预填充的输入 token —— **不需要额外 RPC，也不需要手机轮询**，
   * 桌面端本地算好，搭已有的 live 广播 3 秒一报。
   */
  private speeds = new Map<
    string,
    { at: number; firstAt: number; input: number; output: number; lastAt: number }
  >()
  private cache = new Map<string, RemoteMessage[]>()
  private qrCache = new Map<string, string>()
  /** 模型/思考等级每 4 秒批量问一次 pi，避免手机下拉反复开就反复 RPC */
  private modelsCache: { at: number; value: RemoteModels } | null = null
  private refreshing = new Set<string>()
  private refreshQueue = new Set<string>()
  private refreshTimers = new Map<string, NodeJS.Timeout>()
  private liveTimer: NodeJS.Timeout | null = null
  /** 手机侧刚请求过中止的 pane：用来把 pi 随后的 "Retry cancelled" 静默掉 */
  private aborting = new Set<string>()
  private lastError = ''
  private libraryCache: { at: number; value: RemoteLibrary } | null = null
  private pendingActions = new Map<string, Promise<string>>()
  /** 固定隧道的域名是手填的，进程连上不代表域名已指向本机，顺手探一次 /health */
  private healthProbe: { url: string; at: number; ok: boolean; detail: string } | null = null
  private probeRetry = 0
  private probeTimer: NodeJS.Timeout | null = null
  /** 手机端图片落地仓库（内容寻址），消息里只带 /api/image/... 引用 */
  private images = new RemoteImages(join(userDataDir(), 'remote-images'))
  /** 手机端终端：一个进程、一条命令一次 spawn，见 terminal.ts 里的取舍说明 */
  private terminal = new RemoteTerminal({
    cwd: async () => {
      const projects = await this.deps.listProjects()
      return projects.find((project) => !project.archived)?.path ?? homedir()
    }
  })

  constructor(private deps: RemoteDeps) {
    this.server = new RemoteServer({
      verify: (token, name) => this.devices.verify(token, name),
      pair: (code, name, clientId) => this.pair(code, name, clientId),
      panes: () => this.panes(),
      library: () => this.library(),
      openSession: (input) => this.openSession(input),
      newSession: (projectId) => this.newSession(projectId),
      closePane: (paneId) => this.closePane(paneId),
      messages: (paneId) => this.messages(paneId),
      live: (paneId) => this.liveOf(paneId),
      contextStats: (paneId) => this.contextStats(paneId),
      prompt: (paneId, text, images, options) => this.prompt(paneId, text, images, options),
      abort: (paneId) => this.abort(paneId),
      respondUi: (paneId, payload) => this.respondUi(paneId, payload),
      image: (name) => this.images.resolve(name),
      localImage: (path) => this.localImage(path),
      can: (scope) => this.can(scope),
      usage: (days) => this.usage(days),
      renameSession: (input) => this.renameSession(input),
      deleteSession: (file) => this.deleteSession(file),
      forkSession: (input) => this.forkRemoteSession(input),
      models: () => this.models(),
      selectModel: (paneId, key) => this.selectModel(paneId, key),
      selectThinking: (paneId, level) => this.selectThinking(paneId, level),
      capabilities: (projectPath) => this.capabilities(projectPath),
      setCapability: (input) => this.setCapability(input),
      settings: () => this.remoteSettings(),
      updateSettings: (patch) => this.updateRemoteSettings(patch),
      listFiles: (path) => this.listFiles(path),
      readFile: (path) => this.readTextFile(path),
      writeFile: (path, content) => this.writeTextFile(path, content),
      makeDirectory: (path) => this.makeDirectory(path),
      renameEntry: (path, name) => this.renameEntry(path, name),
      deleteEntry: (path) => this.deleteEntry(path),
      downloadInfo: (path) => this.downloadInfo(path),
      saveUpload: (dir, name, data) => this.saveUpload(dir, name, data),
      terminalState: (since) => this.terminal.state(since),
      terminalRun: (line) => this.terminal.run(line),
      terminalStop: () => this.terminal.stop(),
      terminalClear: () => this.terminal.clear(),
      touch: (deviceId) => this.devices.touch(deviceId),
      dirs: (path) => this.dirs(path),
      makeDir: (path, name) => this.makeDir(path, name),
      createProject: (input) => this.createProject(input)
    })
    this.tunnel = new CloudflaredTunnel({
      onChange: () => {
        void this.pushStatus()
      }
    })
    this.ngrok = new NgrokTunnel({
      onChange: () => {
        void this.pushStatus()
      }
    })
    this.sakura = new SakuraFrpc({
      onChange: () => {
        void this.pushStatus()
      }
    })
    this.sign = new SakuraSign({
      onChange: (status) => {
        this.deps.send('remote:sakura', this.sakuraPanelSync(status))
        // 任何有文案的状态都要落盘（以前只落 done）：应用重启后内存里的状态是空的，
        // 界面会拿落盘文案兜底，只落成功就会出现「今天已签到」而接口说没签的矛盾。
        if (status.message && status.state !== 'idle') {
          this.config.sakuraSigninResult = status.message
          this.config.sakuraSigninResultDay = dayKey(new Date())
          void this.deps.saveSettings({ remote: this.config })
        }
        // 签到成功的时间单独记（界面上的「上次成功」只认真正成功过）
        if (status.state === 'done' && status.lastAt !== this.config.sakuraSigninLast) {
          this.config.sakuraSigninLast = status.lastAt
          void this.deps.saveSettings({ remote: this.config })
        }
        // 「上次尝试」单独记一份：定时任务失败了也要能在界面上看出来它确实跑过
        if (status.lastTryAt && status.lastTryAt !== this.config.sakuraSigninLastTry) {
          this.config.sakuraSigninLastTry = status.lastTryAt
          void this.deps.saveSettings({ remote: this.config })
        }
      }
    })
    this.rotateCode()
  }

  async init(): Promise<void> {
    const settings = await this.deps.loadSettings()
    this.config = { ...this.config, ...(settings.remote ?? {}) }
    this.sign.setRunner(async () => {
      await this.runScheduledCheckin()
    })
    this.sign.schedule(this.config.sakuraSignin, this.config.sakuraSigninAt)
    if (this.config.enabled) await this.start()
    if (this.config.sakuraToken) void this.refreshSakura()
  }

  private rotateCode(): void {
    // 自动化测试用：固定配对码，避免每次启动或配对后都要从界面读取
    this.server?.resetPairAttempts()
    const forced = process.env.PI_STUDIO_REMOTE_CODE ?? ''
    if (/^\d{6,8}$/u.test(forced)) {
      this.code = forced
      this.codeExpiresAt = Date.now() + 24 * 60 * 60_000
      return
    }
    // 8 位而不是 6 位：公网端口会被扫到，多两位把暴力猜中的概率压到万分之一以下
    this.code = String(randomInt(0, 100_000_000)).padStart(8, '0')
    this.codeExpiresAt = Date.now() + CODE_TTL
  }

  private panes(): RemotePaneInfo[] {
    return this.registry.list()
  }

  /** 历史会话与项目列表：只在手机打开抽屉时拉，缓存 5 秒避免反复解析 JSONL */
  async library(): Promise<RemoteLibrary> {
    const cached = this.libraryCache
    if (cached && Date.now() - cached.at < 5_000) return cached.value
    const [projects, sessions] = await Promise.all([this.deps.listProjects(), this.deps.listSessions()])
    const value: RemoteLibrary = {
      projects,
      sessions: sessions.slice(0, 300).map((session) => ({
        id: session.id,
        file: session.file,
        cwd: session.cwd,
        title: session.title,
        updatedAt: session.updatedAt,
        messageCount: session.messageCount,
        model: session.model,
        preview: session.preview
      }))
    }
    this.libraryCache = { at: Date.now(), value }
    return value
  }

  /** 同一个会话/项目并发点击时合并成一次，避免桌面端启动两个 pane */
  private runAction(key: string, task: () => Promise<RemoteUiResult>): Promise<string> {
    const pending = this.pendingActions.get(key)
    if (pending) return pending
    const promise = task()
      .then((result) => {
        if (!result.ok) throw new Error(result.error || '桌面端拒绝了该操作')
        if (!result.paneId) throw new Error('桌面端没有返回对话')
        this.libraryCache = null
        return result.paneId
      })
      .finally(() => {
        this.pendingActions.delete(key)
      })
    this.pendingActions.set(key, promise)
    return promise
  }

  async openSession(input: { file: string; cwd: string; title?: string }): Promise<string> {
    // 只允许打开 pi 会话目录里真实存在的记录，避免手机把路径当参数乱传
    if (!isPathInside(input.file, piSessionsDir()) || !input.file.toLowerCase().endsWith('.jsonl')) {
      throw new Error('只能打开 pi 会话目录内的记录')
    }
    const info = await stat(input.file).catch(() => null)
    if (!info?.isFile()) throw new Error('会话文件不存在，可能已被删除')
    return this.runAction(`open:${input.file}`, () => this.deps.openSession(input))
  }

  async newSession(projectId: string): Promise<string> {
    return this.runAction(`new:${projectId}`, () => this.deps.newSession(projectId))
  }

  /** 关掉桌面端一个打开中的对话。只关窗口：会话记录还在电脑的「历史」里，随时能再打开 */
  async closePane(paneId: string): Promise<RemoteUiResult> {
    const id = String(paneId ?? '').trim()
    if (!id) throw new Error('缺少对话 id')
    const result = await this.deps.closePane(id)
    if (result.ok) {
      this.live.delete(id)
      this.registry.remove(id)
      this.libraryCache = null
    }
    return result
  }

  /** 轮询模式下拿当前 pane 的流式片段，SSE 被链路缓冲时手机也能看到进度 */
  private liveOf(paneId: string): {
    text: string
    thinking: string
    tools: { id: string; name: string; status: string }[]
    streaming: boolean
    speeds: { decode: number; prefill: number }
  } {
    const live = this.live.get(paneId) ?? { text: '', thinking: '', tools: [] }
    return {
      text: live.text,
      thinking: live.thinking,
      tools: live.tools,
      streaming: !!this.registry.get(paneId)?.streaming,
      speeds: this.speedsOf(paneId)
    }
  }

  /**
   * 上下文占用（手机端那行小字）：直接问 pi 的 get_session_stats，
   * 桌面右侧边栏用的同一份数据。手机只在进会话时拉一次、生成中每 5 秒拉一次，
   * 每次一个 RPC + 约 200 字节响应，隧道开销可忽略。
   */
  async contextStats(paneId: string): Promise<{
    tokens: number
    contextWindow: number
    percent: number
  }> {
    const response = await this.deps.pi.command(paneId, { type: 'get_session_stats' }, 8_000)
    const data = (response?.data ?? {}) as {
      contextUsage?: { tokens?: number; contextWindow?: number; percent?: number }
    }
    const ctx = data.contextUsage ?? {}
    return {
      tokens: Number(ctx.tokens ?? 0),
      contextWindow: Number(ctx.contextWindow ?? 0),
      percent: Number(ctx.percent ?? 0)
    }
  }

  /** 当前选中的通道实例，cloudflared / ngrok / 樱花各自维护状态 */
  private activeSnapshot(): { state: TunnelState; url: string; detail: string } {
    if (this.config.tunnel === 'ngrok') return this.ngrok.snapshot
    if (this.config.tunnel === 'sakura') {
      const snap = this.sakura.snapshot
      return { state: snap.state, url: this.sakuraUrl(), detail: snap.detail }
    }
    return this.tunnel.snapshot
  }

  /** 樱花隧道对外地址：手填优先，否则按选中隧道从节点域名推导 */
  private sakuraUrl(): string {
    const manual = this.config.sakuraUrl.trim().replace(/\/+$/u, '')
    if (manual) return manual
    const ids = this.config.sakuraTunnelId
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
    for (const id of ids) {
      const hit = this.sakuraTunnels.find((item) => String(item.id) === id)
      if (hit?.url) return hit.url.replace(/\/+$/u, '')
    }
    return ''
  }

  private sakuraPanelSync(sign = this.sign.status): SakuraPanel {
    const path = this.config.sakuraFrpcPath.trim() || bundledFrpc()
    // 账号信息里的签到状态是实时查的，比网页窗口的缓存准，优先用它兜底展示
    const account = this.sakuraAccount
    // 内存里没有状态时，只允许用**今天的**落盘文案兜底；跨天的旧结果会让人以为今天签过了
    const stored = this.config.sakuraSigninResultDay === dayKey(new Date()) ? this.config.sakuraSigninResult : ''
    const merged = {
      ...sign,
      lastAt: sign.lastAt || this.config.sakuraSigninLast,
      lastTryAt: sign.lastTryAt || this.config.sakuraSigninLastTry,
      message:
        sign.message ||
        stored ||
        (account && !account.signed && this.config.sakuraSignin ? '今天还没签到' : ''),
      ...(account
        ? { signedToday: sign.state === 'done' ? sign.signedToday : account.signed, days: account.signDays }
        : {})
    }
    return {
      account,
      tunnels: this.sakuraTunnels,
      loaded: this.sakuraLoaded,
      error: this.sakuraError,
      sign: merged,
      frpcReady: existsSync(path),
      frpcPath: path
    }
  }

  private async refreshSakura(): Promise<void> {
    const token = this.config.sakuraToken.trim()
    if (!looksLikeToken(token)) {
      this.sakuraAccount = null
      this.sakuraTunnels = []
      this.sakuraError = token ? '访问密钥应为 16 或 32 位字母数字' : ''
      this.sakuraLoaded = false
      return
    }
    try {
      const [account, tunnels] = await Promise.all([fetchAccount(token), fetchTunnels(token)])
      this.sakuraAccount = account
      this.sakuraTunnels = tunnels
      this.sakuraError = ''
      this.sakuraLoaded = true
      // 选了隧道却没填地址时，把推导出来的地址写回配置，手机端扫的码才稳定
      if (!this.config.sakuraUrl.trim()) {
        const derived = this.sakuraUrl()
        if (derived) {
          this.config.sakuraUrl = derived
          await this.deps.saveSettings({ remote: this.config }).catch(() => undefined)
        }
      }
    } catch (error) {
      this.sakuraAccount = null
      this.sakuraTunnels = []
      this.sakuraLoaded = false
      this.sakuraError = error instanceof Error ? error.message : String(error)
    }
  }

  async sakuraPanel(refresh = false): Promise<SakuraPanel> {
    if (refresh) await this.refreshSakura()
    return this.sakuraPanelSync()
  }

  async openSakuraLogin(): Promise<void> {
    await this.sign.openLogin()
  }

  async sakuraCheckin(): Promise<SakuraPanel> {
    // 不等整轮跑完：需要拖滑块时可能要好几分钟，按钮不该一直卡在「处理中」
    // 进度靠 onChange → remote:sakura 实时推给界面
    void (async () => {
      this.sign.touchAttempt()
      // 先试直接调接口：成了连窗口都不用开；没成再走页面流程，并把原因带过去
      const hint = await this.attemptApiSign()
      if (hint) await this.sign.checkin({ interactive: true, hint })
    })()
    return this.sakuraPanel()
  }

  /**
   * 先试「带着网页登录态直接调签到接口」。
   * 返回空串表示这事已经办完了（不用再开窗口）；返回一句话表示要回落到页面流程。
   *
   * 为什么先试它：实测官方 `api.natfrp.com/v4/user/sign` 只认 SESSION（访问密钥会被拒），
   * 而 persist:sakura 里正好有那份登录态；走成就不需要开网页、不需要过 GeeTest，
   * 也不依赖某个会话在跑。失败了只是多一个请求，后面的页面流程与以前完全一样。
   * 为什么以访问密钥查到的状态为准：签没签上只有服务端知道，接口响应文案不算证据。
   */
  private async attemptApiSign(): Promise<string> {
    const token = this.config.sakuraToken.trim()
    if (!looksLikeToken(token)) return '没有访问密钥，无法确认签到结果'
    const attempt = await this.sign.signViaApi()
    if (!attempt.attempted) return attempt.detail
    try {
      const account = await fetchAccount(token)
      this.sakuraAccount = account
      if (account.signed) {
        this.sign.markSigned(
          `已自动签到（直接走接口，没开网页、没过验证码），连续 ${account.signDays} 天`,
          account.signDays,
          account.signTraffic
        )
        return ''
      }
      return attempt.detail
    } catch (error) {
      // 确认不了状态就当没成，回落页面流程（比误报成功安全）
      return (
        attempt.detail +
        '；确认状态失败：' +
        (error instanceof Error ? error.message : String(error)).slice(0, 60)
      )
    }
  }

  /** 定时签到：先用访问密钥探一次，已签到就不打扰用户、也不弹窗口 */
  private async runScheduledCheckin(): Promise<void> {
    if (!this.config.sakuraSignin) return
    // 先把「上次尝试」记上：后面无论成功失败，界面都能证明定时任务确实跑过
    this.sign.touchAttempt()
    if (looksLikeToken(this.config.sakuraToken)) {
      try {
        const account = await fetchAccount(this.config.sakuraToken)
        this.sakuraAccount = account
        if (account.signed) {
          // 状态与落盘都交给 onChange：state=done 时会写 sakuraSigninLast/Result
          this.sign.markSigned(`今天已经签到过了，连续 ${account.signDays} 天`, account.signDays, account.signTraffic)
          return
        }
      } catch {
        // API 查不到就退回网页流程
      }
    }
    const hint = await this.attemptApiSign()
    if (!hint) return
    await this.sign.checkin({ interactive: false, hint })
  }

  async installFrpc(): Promise<{ ok: boolean; error?: string; version?: string }> {
    const progress = (next: DownloadProgress): void => {
      this.deps.send('remote:download', next)
    }
    try {
      const result = await downloadFrpc(progress)
      if (this.config.enabled && this.config.tunnel === 'sakura' && this.server.port) {
        await this.sakura.stop()
        await this.startTunnel()
      }
      return { ok: true, version: result.version }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      progress({ active: false, source: '', received: 0, total: 0, speed: 0, error: message })
      return { ok: false, error: message }
    }
  }

  private async baseUrl(): Promise<string> {
    const custom = this.config.customUrl.trim().replace(/\/+$/u, '')
    if (this.config.tunnel === 'custom' && custom) return custom
    const tunnel = this.activeSnapshot()
    if (this.config.tunnel !== 'off' && this.config.tunnel !== 'custom' && tunnel.state === 'online' && tunnel.url) {
      return tunnel.url
    }
    // 没有公网通道也没关系：同一 WiFi 下局域网地址同样可以扫码
    const port = this.server.port
    if (port && this.config.listenLan) {
      const [first] = lanAddresses()
      if (first) return `http://${first}:${port}`
    }
    return ''
  }

  private async qrFor(url: string): Promise<string> {
    if (!url) return ''
    const cached = this.qrCache.get(url)
    if (cached) return cached
    const data = await QRCode.toDataURL(url, {
      margin: 1,
      width: 360,
      color: { dark: '#1f2430', light: '#ffffff' }
    }).catch(() => '')
    if (data) {
      this.qrCache.clear()
      this.qrCache.set(url, data)
    }
    return data
  }

  private statusSync(state?: TunnelState, url?: string, detail?: string): RemoteStatus {
    const port = this.server.port
    const localUrl = port ? `http://127.0.0.1:${port}` : ''
    const tunnel = this.activeSnapshot()
    const custom = this.config.customUrl.trim().replace(/\/+$/u, '')
    const publicUrl = this.config.tunnel === 'custom' ? custom : (state ?? tunnel.state) === 'online' ? url || tunnel.url : ''
    // 手动反代由外部维持，配了地址就视为可用
    const tunnelState: TunnelState =
      this.config.tunnel === 'custom' ? (custom ? 'online' : 'off') : (state ?? tunnel.state)
    const lanUrls = port && this.config.listenLan ? lanAddresses().map((ip) => `http://${ip}:${port}`) : []
    let tunnelDetail = detail ?? tunnel.detail
    if (this.config.tunnel === 'custom') {
      tunnelDetail = custom ? '由外部反向代理转发到本机端口' : '填入反代地址后即可扫码'
    } else if (this.config.tunnel === 'named' && !this.config.fixedUrl.trim()) {
      tunnelDetail = '固定隧道需要先填 Cloudflare 上的对外域名'
    } else if (this.config.tunnel === 'ngrok' && (!this.config.ngrokDomain.trim() || !this.config.ngrokToken.trim())) {
      tunnelDetail = 'ngrok 需要填固定域名与 authtoken'
    } else if (this.config.tunnel === 'sakura' && !looksLikeToken(this.config.sakuraToken)) {
      tunnelDetail = '樱花 frp 需要先填访问密钥（16 或 32 位）'
    } else if (this.config.tunnel === 'sakura' && !this.config.sakuraTunnelId.trim()) {
      tunnelDetail = '樱花 frp 需要先选一条要托管的隧道'
    }
    return {
      enabled: this.config.enabled,
      port,
      localUrl,
      lanUrls,
      publicUrl,
      tunnel: this.config.tunnel,
      tunnelState,
      tunnelDetail,
      pairingCode: this.config.enabled ? this.code : '',
      pairingExpiresAt: this.codeExpiresAt,
      devices: this.devices.list(),
      config: { ...this.config },
      qr: '',
      ...(this.lastError ? { error: this.lastError } : {})
    }
  }

  /**
   * 从公网拉一次 /health，确认固定域名真的转到了本机。
   * HTTPS 走 Cloudflare 边缘，DNS 或 Public Hostname 没配好时这里会失败，
   * 比只在界面上显示「已就绪」有用得多。
   */
  /** /health 只回 {"ok":true}，别再依赖应用名做指纹 */
  private static healthOk(body: string): boolean {
    try {
      return (JSON.parse(body) as { ok?: boolean }).ok === true
    } catch {
      return false
    }
  }

  /** 证书不在信任链里时 fetch 只会抛 "fetch failed"，真正的错误码藏在 cause 里 */
  private static certFailure(error: unknown): boolean {
    let cursor: unknown = error
    for (let depth = 0; depth < 4 && cursor; depth += 1) {
      const node = cursor as { code?: string; message?: string; cause?: unknown }
      if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO|ERR_TLS/iu.test(`${node.code ?? ''} ${node.message ?? ''}`)) {
        return true
      }
      cursor = node.cause
    }
    return false
  }

  /** 自签证书场景下放弃校验再读一次 /health，用来区分「隧道坏了」和「证书没被信任」 */
  private insecureHealth(url: string): Promise<boolean> {
    return new Promise((resolve) => {
      let target: URL
      try {
        target = new URL(`${url}/health`)
      } catch {
        resolve(false)
        return
      }
      const req = httpsRequest(
        {
          hostname: target.hostname,
          port: target.port || 443,
          path: `${target.pathname}${target.search}`,
          method: 'GET',
          rejectUnauthorized: false,
          timeout: 8000,
          headers: { host: target.host }
        },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => {
            body += chunk
          })
          res.on('end', () => resolve(RemoteManager.healthOk(body)))
        }
      )
      req.on('error', () => resolve(false))
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
      req.end()
    })
  }

  private async probeFixedUrl(url: string, retry = true): Promise<{ ok: boolean; detail: string }> {
    const cached = this.healthProbe
    if (cached && cached.url === url && Date.now() - cached.at < 15_000) return cached
    let ok = false
    let detail = ''
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const response = await fetch(`${url}/health`, { signal: controller.signal })
      const body = await response.text()
      ok = response.ok && RemoteManager.healthOk(body)
      if (!ok) detail = `域名能连上，但返回的不是 Pi Studio（HTTP ${response.status}）`
    } catch (error) {
      if (RemoteManager.certFailure(error) && (await this.insecureHealth(url))) {
        // 自签证书：TLS 校验过不去，但隧道本身是通的
        ok = true
      } else {
        detail = `从公网打开 ${url} 失败：${error instanceof Error ? error.message : String(error)}`
      }
    } finally {
      clearTimeout(timer)
    }
    this.healthProbe = { url, at: Date.now(), ok, detail }
    if (ok) {
      this.probeRetry = 0
    } else if (retry && this.probeRetry < 3 && !this.probeTimer) {
      // DNS 与证书生效通常要几十秒，失败后自动再试几次
      this.probeRetry += 1
      this.probeTimer = setTimeout(() => {
        this.probeTimer = null
        this.healthProbe = null
        void this.pushStatus()
      }, 20_000)
    }
    return this.healthProbe
  }

  /** 带二维码的完整状态，供设置页与 IPC 使用 */
  async status(): Promise<RemoteStatus> {
    const base = this.statusSync()
    // 樱花隧道由 frpc 自己维持，进程活着不代表地址真的通，同样回探一次
    if (this.config.tunnel === 'sakura' && base.tunnelState === 'online' && base.publicUrl) {
      const probe = await this.probeFixedUrl(base.publicUrl)
      if (probe.ok) {
        base.tunnelDetail = '樱花隧道已连接，地址访问正常'
      } else if (/certificate|self.signed|SSL|TLS|证书/iu.test(probe.detail)) {
        // 自动 HTTPS 默认是自签证书，浏览器第一次会拦一下，这不算隧道坏
        base.tunnelDetail = '樱花隧道已连接（自签证书，浏览器首次打开需点「继续访问」）'
      } else {
        base.tunnelDetail = probe.detail
      }
    }
    const manual = this.config.tunnel === 'named' || this.config.tunnel === 'ngrok' || this.config.tunnel === 'custom'
    if (manual && base.tunnelState === 'online' && base.publicUrl) {
      // 手动地址（樱花 frp / Tailscale）只填了地址不代表隧道真的通，从本机回探一次 /health
      const probe = await this.probeFixedUrl(base.publicUrl, this.config.tunnel !== 'custom')
      if (probe.ok) {
        const label =
          this.config.tunnel === 'ngrok' ? 'ngrok 隧道' : this.config.tunnel === 'custom' ? '外部隧道' : '固定隧道'
        base.tunnelDetail = `${label}已连接，地址访问正常`
      } else {
        base.tunnelDetail = probe.detail
        // 地址连不上就别硬说「已就绪」，否则用户会以为能扫码
        if (this.config.tunnel === 'custom') base.tunnelState = 'error'
      }
    }
    const baseUrl = await this.baseUrl()
    const target = baseUrl ? `${baseUrl}/#p=${this.code}` : ''
    return { ...base, qr: await this.qrFor(target) }
  }

  private async pushStatus(): Promise<void> {
    this.deps.send('remote:status', await this.status())
  }

  /** 四种通道各有各的二进制与进程，启动前先停掉其它几个 */
  private async startTunnel(): Promise<void> {
    if (this.config.tunnel === 'sakura') {
      this.tunnel.stop()
      this.ngrok.stop()
      const ids = this.config.sakuraTunnelId
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
      // 还没填密钥或没选隧道时保持 off，让 statusSync 给出引导文案而不是报错
      if (!looksLikeToken(this.config.sakuraToken) || ids.length === 0) {
        await this.sakura.stop()
        return
      }
      const bin = await resolveFrpc(this.config.sakuraFrpcPath)
      await this.sakura.start(bin, this.config.sakuraToken, ids)
      return
    }
    await this.sakura.stop()
    if (this.config.tunnel === 'ngrok') {
      this.tunnel.stop()
      const bin = await resolveNgrok(this.config.ngrokPath)
      await this.ngrok.start(this.server.port, bin, {
        token: this.config.ngrokToken,
        domain: this.config.ngrokDomain
      })
      return
    }
    this.ngrok.stop()
    if (this.config.tunnel !== 'cloudflared' && this.config.tunnel !== 'named') {
      this.tunnel.stop()
      return
    }
    const bin = await resolveCloudflared(this.config.cloudflaredPath)
    await this.tunnel.start(this.server.port, bin, {
      named: this.config.tunnel === 'named',
      token: this.config.tunnelToken,
      url: this.config.fixedUrl
    })
  }

  async start(): Promise<RemoteStatus> {
    this.lastError = ''
    if (!this.config.enabled) {
      this.config.enabled = true
      await this.deps.saveSettings({ remote: this.config })
    }
    if (!this.server.port) {
      try {
        await this.server.start(this.config.port || 0, this.config.listenLan ? '0.0.0.0' : '127.0.0.1')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.lastError = `端口 ${this.config.port} 不可用：${message}`
        this.config.enabled = false
        await this.deps.saveSettings({ remote: this.config })
        const status = await this.status()
        this.deps.send('remote:status', status)
        return status
      }
    }
    await this.startTunnel()
    const status = await this.status()
    this.deps.send('remote:status', status)
    return status
  }

  async stop(): Promise<RemoteStatus> {
    this.tunnel.stop()
    this.ngrok.stop()
    await this.sakura.stop()
    await this.server.stop()
    this.live.clear()
    this.cache.clear()
    this.healthProbe = null
    this.probeRetry = 0
    if (this.probeTimer) {
      clearTimeout(this.probeTimer)
      this.probeTimer = null
    }
    const status = await this.status()
    this.deps.send('remote:status', status)
    return status
  }

  async update(patch: Partial<RemoteConfig>): Promise<RemoteStatus> {
    const next: RemoteConfig = { ...this.config, ...patch }
    const restart =
      next.enabled !== this.config.enabled ||
      next.port !== this.config.port ||
      next.tunnel !== this.config.tunnel ||
      next.tunnelToken !== this.config.tunnelToken ||
      next.fixedUrl !== this.config.fixedUrl ||
      next.customUrl !== this.config.customUrl ||
      next.listenLan !== this.config.listenLan ||
      next.cloudflaredPath !== this.config.cloudflaredPath ||
      next.ngrokToken !== this.config.ngrokToken ||
      next.ngrokDomain !== this.config.ngrokDomain ||
      next.ngrokPath !== this.config.ngrokPath ||
      next.sakuraToken !== this.config.sakuraToken ||
      next.sakuraTunnelId !== this.config.sakuraTunnelId ||
      next.sakuraUrl !== this.config.sakuraUrl ||
      next.sakuraFrpcPath !== this.config.sakuraFrpcPath
    const sakuraChanged =
      next.sakuraToken !== this.config.sakuraToken || next.sakuraTunnelId !== this.config.sakuraTunnelId
    const signChanged =
      next.sakuraSignin !== this.config.sakuraSignin || next.sakuraSigninAt !== this.config.sakuraSigninAt
    this.config = next
    await this.deps.saveSettings({ remote: next })
    // 签到开关与时间不触发隧道重启，单独交给调度器
    if (signChanged) this.sign.schedule(next.sakuraSignin, next.sakuraSigninAt)
    if (next.enabled && sakuraChanged && next.sakuraToken) void this.refreshSakura()
    if (!next.enabled) {
      await this.stop()
    } else if (restart || !this.server.port) {
      // server.port 为空说明服务被停过，只改配置不会自动拉起，这里一并恢复
      await this.stop()
      await this.start()
    }
    const status = await this.status()
    this.deps.send('remote:status', status)
    return status
  }

  async rotateCodeNow(): Promise<RemoteStatus> {
    this.rotateCode()
    const status = await this.status()
    this.deps.send('remote:status', status)
    return status
  }

  async revoke(deviceId: string): Promise<RemoteStatus> {
    await this.devices.revoke(deviceId)
    this.server.closeDevice(deviceId)
    const status = await this.status()
    this.deps.send('remote:status', status)
    return status
  }

  async revokeAll(): Promise<RemoteStatus> {
    await this.devices.revokeAll()
    for (const device of this.devices.list()) this.server.closeDevice(device.id)
    const status = await this.status()
    this.deps.send('remote:status', status)
    return status
  }

  /**
   * 手机端安装包：与桌面端分开更新（实现都在 `apkStore.ts`）。
   * 不要把 apk 的绝对路径发给渲染进程，用不上，也没必要把目录结构抛给前端。
   */
  private static publicApk(info: ApkInfo | null): RemoteApkInfo | null {
    return info
      ? {
          versionName: info.versionName,
          versionCode: info.versionCode,
          size: info.size,
          builtAt: info.builtAt,
          source: info.source
        }
      : null
  }

  async apkStatus(): Promise<RemoteApkStatus> {
    return { current: RemoteManager.publicApk(await readApkInfo()), latest: null, hasUpdate: false, auto: true }
  }

  async apkCheck(): Promise<RemoteApkStatus> {
    const status = await checkApkUpdate()
    return { ...status, current: RemoteManager.publicApk(status.current) }
  }

  async apkDownload(): Promise<{ ok: boolean; error?: string; version?: string }> {
    const result = await downloadApk((received, total, speed) => {
      this.deps.send('remote:download', { active: true, source: '手机安装包', received, total, speed })
    })
    this.deps.send('remote:download', {
      active: false,
      source: '手机安装包',
      received: 0,
      total: 0,
      speed: 0,
      error: result.error
    })
    return result
  }

  async apkReset(): Promise<RemoteApkStatus> {
    await resetApk()
    return this.apkStatus()
  }

  async installTunnel(): Promise<{ ok: boolean; error?: string; source?: string }> {
    const progress = (next: DownloadProgress): void => {
      this.deps.send('remote:download', next)
    }
    try {
      const result = await downloadCloudflared(progress)
      if (this.config.enabled && this.server.port) {
        this.tunnel.stop()
        this.ngrok.stop()
        await this.startTunnel()
      }
      return { ok: true, source: result.source }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      progress({ active: false, source: '', received: 0, total: 0, speed: 0, error: message })
      return { ok: false, error: message }
    }
  }

  async installNgrok(): Promise<{ ok: boolean; error?: string; source?: string }> {
    const progress = (next: DownloadProgress): void => {
      this.deps.send('remote:download', next)
    }
    try {
      const result = await downloadNgrok(progress)
      if (this.config.enabled && this.server.port) {
        this.tunnel.stop()
        this.ngrok.stop()
        await this.startTunnel()
      }
      return { ok: true, source: result.source }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      progress({ active: false, source: '', received: 0, total: 0, speed: 0, error: message })
      return { ok: false, error: message }
    }
  }

  // ---- 由主进程转发进来的 pi 生命周期 ----

  registerPane(paneId: string, input: { cwd: string; sessionFile?: string; model?: string; title?: string }): void {
    this.registry.add(paneId, input)
    void this.pushPane(paneId)
    void this.deps.pi
      .command(paneId, { type: 'get_state' }, 10_000)
      .then((response) => {
        const name = response?.data?.sessionName
        if (typeof name === 'string' && name.trim()) {
          this.registry.patch(paneId, { title: name.trim() })
          void this.pushPane(paneId)
        }
      })
      .catch(() => undefined)
  }

  unregisterPane(paneId: string): void {
    this.registry.remove(paneId)
    this.cache.delete(paneId)
    this.live.delete(paneId)
    this.server.broadcast('pane-removed', { paneId })
  }

  private async pushPane(paneId: string): Promise<void> {
    const meta = this.registry.get(paneId)
    if (!meta) return
    this.server.broadcast('pane', {
      pane: {
        id: meta.id,
        title: meta.title,
        projectName: meta.projectName,
        projectPath: meta.projectPath,
        status: meta.status,
        streaming: meta.streaming,
        model: meta.model,
        // 手机端拿这个文件去改名 / 删除；漏了它，首页长按就只剩「关闭窗口」
        sessionFile: meta.sessionFile,
        updatedAt: meta.updatedAt
      }
    })
  }

  onPiEvent(paneId: string, event: PiRecord): void {
    const type = String(event?.type ?? '')
    if (!this.registry.get(paneId)) return

    if (type === 'message_start' && event.message?.role === 'assistant') {
      this.live.set(paneId, { text: '', thinking: '', tools: [] })
      // 新一轮开始：预填充计时从这里起（usage.input 就是本次要预填充的 token 数）
      const usage = event.message?.usage as { input?: number } | undefined
      this.speeds.set(paneId, {
        at: Date.now(),
        firstAt: 0,
        input: Number(usage?.input ?? 0),
        output: 0,
        lastAt: Date.now()
      })
      this.registry.patch(paneId, { streaming: true, status: 'thinking' })
      void this.pushPane(paneId)
      this.server.broadcast('live', { paneId, text: '', thinking: '', tools: [], streaming: true })
      return
    }

    if (type === 'message_update') {
      const update = event.assistantMessageEvent
      const live = this.live.get(paneId) ?? { text: '', thinking: '', tools: [] }
      if (update?.type === 'text_delta') live.text += String(update.delta ?? '')
      else if (update?.type === 'thinking_delta') live.thinking += String(update.delta ?? '')
      else if (update?.type === 'toolcall_end' && update.toolCall) {
        const call = update.toolCall
        if (!live.tools.some((item) => item.id === call.id)) {
          live.tools.push({
            id: String(call.id ?? ''),
            name: String(call.name ?? 'tool'),
            status: 'running'
          })
        }
      } else {
        return
      }
      // 首 delta 到达时刻：预填充到此结束，解码计时从这里起。
      // 注意 rpc 模式的 message_update **不带** partial.usage（那是 TUI 内部形态），
      // 逐 delta 拿不到 token 数，所以解码速度用 message_end 的 usage.output 算平均值。
      const sp = this.speeds.get(paneId)
      if (sp && !sp.firstAt && (update?.type === 'text_delta' || update?.type === 'thinking_delta')) {
        sp.firstAt = Date.now()
        this.scheduleSpeeds(paneId)
      }
      this.live.set(paneId, live)
      this.registry.patch(paneId, { streaming: true, status: 'streaming' })
      this.scheduleLive(paneId)
      return
    }

    if (type === 'message_end' && event.message?.role === 'toolResult') {
      // 工具跑完了：把这一条标成 ✓/✗，手机端每一行的状态标识就读这个
      const live = this.live.get(paneId)
      const id = String(event.message?.toolCallId ?? '')
      if (live && id && live.tools.some((item) => item.id === id)) {
        live.tools = live.tools.map((item) =>
          item.id === id
            ? { ...item, status: event.message?.isError ? ('error' as const) : ('done' as const) }
            : item
        )
        this.live.set(paneId, live)
        this.registry.patch(paneId, { streaming: true, status: 'streaming' })
        this.scheduleLive(paneId)
      }
      return
    }

    if (type === 'message_end' && event.message?.role === 'assistant') {
      // 解码速度的权威数据在这里：usage.output 是整条回复的输出 token。
      // 解码速度 = 输出 token /（首 delta 到达 → 本条结束），是本轮平均值。
      const sp = this.speeds.get(paneId)
      if (sp) {
        const usage = event.message?.usage as { output?: number; input?: number } | undefined
        sp.output = Number(usage?.output ?? 0)
        // 预填充的输入 token 也要到 message_end 才有：provider 的 message_start 不带
        // input_tokens（实测 usage.input 一直是 0），message_start 时记下的 input 是 0。
        if (usage?.input) sp.input = Number(usage.input)
        sp.lastAt = Date.now()
        this.server.broadcast('live', {
          paneId,
          ...(this.liveOf(paneId) as object),
          speeds: this.speedsOf(paneId)
        })
      }
      this.scheduleMessages(paneId, 120)
      this.registry.patch(paneId, { status: 'thinking' })
      void this.pushPane(paneId)
      return
    }

    if (type === 'turn_end') {
      // 只是一个助手回合结束：后面可能还有工具执行、下一次 turn，或退避重试。
      // 这里若清掉 streaming，手机端就会在「工具跑很久」「正在重试」时失去停止入口，
      // 而这两段恰恰最需要打断。整轮收尾只认 agent_settled。
      this.live.delete(paneId)
      this.registry.patch(paneId, { status: 'thinking' })
      this.scheduleMessages(paneId, 200)
      // 必须带上 speeds：这条广播会把手机的 live 重置成空，不带 speeds 的话
      // message_end 刚推过去的速率会被瞬间抹成 0，手机端根本来不及显示。
      this.server.broadcast('live', { paneId, text: '', thinking: '', tools: [], streaming: true, speeds: this.speedsOf(paneId) })
      void this.pushPane(paneId)
      return
    }

    if (type === 'agent_settled') {
      const aborted = this.aborting.delete(paneId)
      this.live.delete(paneId)
      // 速率不能立刻删：message_end 刚算出的最终解码/预填充速度要再停留几秒，
      // 手机端才来得及显示「本轮 解码 xx tok/s」。之前立刻删，/api/live 查到的永远是 0。
      const sp = this.speeds.get(paneId)
      if (sp) {
        const id = paneId
        setTimeout(() => {
          // 期间又开了新一轮就别删（新一轮会重建这条记录）
          const cur = this.speeds.get(id)
          if (cur === sp) this.speeds.delete(id)
        }, 6_000)
      }
      this.registry.patch(paneId, { streaming: false, status: 'idle' })
      this.scheduleMessages(paneId, 200)
      // 同上：收尾广播也要带最终速率，否则手机端刚收到的解码/预填充速度会被这条抹成 0。
      // 此刻 speeds 记录还在（6 秒后才删），speedsOf 拿到的就是本轮最终值。
      this.server.broadcast('live', { paneId, text: '', thinking: '', tools: [], streaming: false, speeds: this.speedsOf(paneId) })
      if (aborted) this.server.broadcast('notice', { paneId, kind: 'info', message: '已停止生成' })
      void this.pushPane(paneId)
      return
    }

    if (type === 'session_info_changed' && event.name) {
      this.registry.patch(paneId, { title: String(event.name) })
      void this.pushPane(paneId)
      return
    }

    if (type === 'auto_retry_start') {
      // 模型侧失败后 pi 会退避重试几次。这期间必须保持 streaming=true，
      // 手机端才有「停止」可点（用户往往正是这时想放弃这次请求）。
      // 只报「第几次重试」：手机上是系统 Toast，两行就省略号了，具体报错留在电脑端。
      const attempt = Number(event.attempt ?? 1)
      const max = Number(event.maxAttempts ?? 0)
      const where = max > 1 ? `第 ${attempt}/${max} 次` : ''
      this.registry.patch(paneId, { streaming: true, status: 'thinking' })
      void this.pushPane(paneId)
      this.server.broadcast('notice', {
        paneId,
        kind: 'error',
        message: where ? `模型没连上，正在重试（${where}）` : '模型没连上，正在重试'
      })
      return
    }

    if (type === 'auto_retry_end' && event.success === false) {
      // 用户主动中止时 pi 也会发 success:false（finalError 是 "Retry cancelled"），
      // 那不是故障，别把「Retry cancelled」当红色报错推给手机。
      if (this.aborting.has(paneId)) return
      this.server.broadcast('notice', { paneId, kind: 'error', message: String(event.finalError ?? '请求失败') })
      return
    }

    if (type === 'process_exit') {
      this.aborting.delete(paneId)
      this.live.delete(paneId)
      this.registry.patch(paneId, { streaming: false, status: 'error' })
      this.server.broadcast('notice', { paneId, kind: 'error', message: '电脑上的 pi 进程已退出' })
      void this.pushPane(paneId)
    }
  }

  onUiRequest(paneId: string, request: PiRecord): void {
    if (!this.registry.get(paneId)) return
    const method = String(request?.method ?? '')
    if (method === 'notify') {
      this.server.broadcast('notice', { paneId, kind: request.notifyType ?? 'info', message: String(request.message ?? '') })
      return
    }
    if (!['confirm', 'select', 'input', 'editor'].includes(method)) return
    this.server.broadcast('ui', {
      paneId,
      request: {
        id: request.id,
        method,
        title: request.title,
        message: request.message,
        options: request.options,
        placeholder: request.placeholder,
        prefill: request.prefill
      }
    })
  }

  private scheduleLive(paneId: string): void {
    if (this.liveTimer) return
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null
      for (const [id, live] of this.live) {
        this.server.broadcast('live', { paneId: id, text: live.text, thinking: live.thinking, tools: live.tools, streaming: true, speeds: this.speedsOf(id) })
      }
    }, 150)
  }

  /** 速率 3 秒一报：搭已有的 live 通道，不新开连接也不加轮询 */
  private speedTimer: NodeJS.Timeout | null = null
  private scheduleSpeeds(paneId: string): void {
    if (this.speedTimer) return
    this.speedTimer = setTimeout(() => {
      this.speedTimer = null
      for (const id of this.speeds.keys()) {
        if (!this.live.has(id)) continue
        this.server.broadcast('live', {
          paneId: id,
          ...(this.liveOf(id) as object),
          speeds: this.speedsOf(id)
        })
      }
    }, 3000)
  }

  /**
   * 当前速率：预填充 = 输入 token /（首 delta 到达 - 本轮开始）；
   * 解码 = 输出 token /（首 delta 到达之后的时间），本轮结束前是进行中的估算、
   * 结束后是整条回复的平均值（rpc 模式拿不到逐 delta 的 token 数，只能这样）。
   */
  private speedsOf(paneId: string): { decode: number; prefill: number } {
    const sp = this.speeds.get(paneId)
    if (!sp || !sp.firstAt) return { decode: 0, prefill: 0 }
    const now = Date.now()
    const decodeSec = (now - sp.firstAt) / 1000
    const prefillSec = (sp.firstAt - sp.at) / 1000
    return {
      decode: decodeSec > 0.2 && sp.output > 0 ? Math.round((sp.output / decodeSec) * 10) / 10 : 0,
      prefill: prefillSec > 0.05 && sp.input > 0 ? Math.round(sp.input / prefillSec) : 0
    }
  }

  private scheduleMessages(paneId: string, delay: number): void {
    const existing = this.refreshTimers.get(paneId)
    if (existing) clearTimeout(existing)
    this.refreshTimers.set(
      paneId,
      setTimeout(() => {
        this.refreshTimers.delete(paneId)
        void this.refreshMessages(paneId)
      }, delay)
    )
  }

  private async refreshMessages(paneId: string): Promise<void> {
    if (this.refreshing.has(paneId)) {
      this.refreshQueue.add(paneId)
      return
    }
    this.refreshing.add(paneId)
    try {
      const messages = await this.fetchMessages(paneId)
      this.cache.set(paneId, messages)
      this.server.broadcast('messages', { paneId, messages })
    } catch {
      // 会话可能正在切换，下一次事件会补上
    } finally {
      this.refreshing.delete(paneId)
      if (this.refreshQueue.delete(paneId)) void this.refreshMessages(paneId)
    }
  }

  private async fetchMessages(paneId: string): Promise<RemoteMessage[]> {
    if (!this.registry.get(paneId)) throw new Error('该对话未在电脑上打开')
    const response = await this.deps.pi.command(paneId, { type: 'get_messages' }, 20_000)
    if (response && response.success === false) throw new Error(String(response.error ?? '读取消息失败'))
    return normalizeRemoteMessages(response?.data?.messages ?? [], (data, mimeType) =>
      this.images.save(data, mimeType)
    )
  }

  private async messages(paneId: string): Promise<RemoteMessage[]> {
    const cached = this.cache.get(paneId)
    if (cached) return cached
    const messages = await this.fetchMessages(paneId)
    this.cache.set(paneId, messages)
    return messages
  }

  /**
   * 消息正文里的本地图片：只认位图扩展名 + 绝对路径，档位与 `pi-image://` 一致。
   * 手机端把 Windows 路径的反斜杠换成 `/` 再传，这里 normalize 一下即可。
   */
  private localImage(raw: string): { file: string; mime: string; size: number } | undefined {
    let input = String(raw ?? '').trim()
    if (!input || input.length > 1024 || input.includes('\0')) return undefined
    if (input.startsWith('~/') || input.startsWith('~\\')) input = join(homedir(), input.slice(2))
    const file = normalize(input)
    if (!isAbsolute(file)) return undefined
    const mime = LOCAL_IMAGE_MIME[extname(file).toLowerCase()]
    if (!mime) return undefined
    try {
      const info = statSync(file)
      if (!info.isFile() || info.size <= 0) return undefined
      return { file, mime, size: info.size }
    } catch {
      return undefined
    }
  }

  // —————— 第一批：管理面 ——————

  /** 权限位：手机能改到什么程度，由电脑上的设置决定 */
  private can(scope: 'manage' | 'files' | 'terminal'): boolean {
    const permissions = this.config.permissions
    return !!permissions && permissions[scope] === true
  }

  /** 只接受 pi 会话目录里真实存在的 .jsonl，别的路径一律当参数攻击处理 */
  private assertSessionFile(raw: unknown): string {
    const file = String(raw ?? '').trim()
    if (!file || file.length > 1024 || file.includes('\0')) throw new Error('缺少会话文件')
    if (!isPathInside(file, piSessionsDir()) || !file.toLowerCase().endsWith('.jsonl')) {
      throw new Error('只能操作 pi 会话目录内的记录')
    }
    // 手机传上来的是 URL 里的正斜杠路径；Electron 的 shell.trashItem 在 Windows 上
    // 只认反斜杠，不归一化会报 "Failed to parse path"
    return normalize(file)
  }

  private async usage(days: number): Promise<RemoteUsage> {
    const report = await usageReport(days)
    return {
      totalTokens: report.totalTokens,
      totalCost: report.totalCost,
      last7Days: report.last7Days,
      peak: report.peak,
      points: report.points.map((point) => ({ date: point.date, tokens: point.tokens, cost: point.cost }))
    }
  }

  private async renameSession(input: { file: string; name: string; paneId?: string }): Promise<void> {
    const file = this.assertSessionFile(input.file)
    const name = String(input.name ?? '')
      .replace(/[\r\n]+/gu, ' ')
      .trim()
      .slice(0, 120)
    if (!name) throw new Error('会话名称不能为空')
    // 会话正在电脑上跑着时交给 pi 追加 session_info，避免两边同时写同一个 JSONL
    let writtenByPi = false
    if (input.paneId && this.registry.get(input.paneId)) {
      try {
        const response = await this.deps.pi.command(input.paneId, { type: 'set_session_name', name }, 10_000)
        writtenByPi = !response || response.success !== false
      } catch {
        writtenByPi = false
      }
      if (writtenByPi) {
        this.registry.patch(input.paneId, { title: name })
        void this.pushPane(input.paneId)
      }
    }
    if (!writtenByPi) await appendSessionName(file, name)
    this.libraryCache = null
  }

  private async deleteSession(rawFile: unknown): Promise<void> {
    const file = this.assertSessionFile(rawFile)
    await shell.trashItem(file)
    await pruneSessionTools({ files: [file] })
    this.libraryCache = null
  }

  private async forkRemoteSession(input: {
    file: string
    role: 'user' | 'assistant'
    timestamp: number
    text?: string
  }): Promise<{ file: string; title: string }> {
    const file = this.assertSessionFile(input.file)
    const result = await forkSession({
      sessionFile: file,
      role: input.role === 'assistant' ? 'assistant' : 'user',
      timestamp: input.timestamp,
      text: input.text
    })
    // 分叉出来的会话沿用原名，列表里两条一模一样根分不出谁是谁 → 自动补编号
    const title = await this.numberForkedSession(file, result.file, result.title)
    this.libraryCache = null
    return { file: result.file, title }
  }

  /**
   * 给分叉出来的会话起「原名 2」这种编号名（GPI → GPI 2 → GPI 3）。
   *
   * 只在**同一个项目**里比号，不跨项目抢；从「GPI 2」再分叉要得到「GPI 3」，
   * 所以先剥掉尾号拿到词干，再取同词干里最大的号 +1。
   * 算不出来就保持原名 —— 编号是锦上添花，不能把分叉本身搞失败。
   */
  private async numberForkedSession(from: string, to: string, fallback: string): Promise<string> {
    try {
      const sessions = await this.deps.listSessions()
      const source = sessions.find((item) => item.file === from)
      const base = String(source?.title || fallback || '').trim()
      if (!base) return fallback
      const stem = base.replace(/\s+\d+$/u, '') || base
      const taken = new Set(
        sessions
          .filter((item) => item.file !== to && item.cwd === (source?.cwd ?? ''))
          .map((item) => String(item.title || '').trim())
      )
      let max = 1
      for (const name of taken) {
        const m = /^(.*)\s+(\d+)$/u.exec(name)
        if (m && m[1].trim() === stem) max = Math.max(max, Number(m[2]) || 1)
        else if (name === stem) max = Math.max(max, 1)
      }
      let n = max + 1
      let name = `${stem} ${n}`
      while (taken.has(name)) {
        n += 1
        name = `${stem} ${n}`
      }
      await appendSessionName(to, name)
      return name
    } catch {
      return fallback
    }
  }

  /** 每个打开着的会话实际可选的模型与思考等级，直接问 pi，不自己猜 */
  private async models(): Promise<RemoteModels> {
    const cached = this.modelsCache
    if (cached && Date.now() - cached.at < 4_000) return cached.value
    const panes = await Promise.all(
      this.registry.list().map(async (pane) => {
        const [stateRes, modelsRes, levelsRes] = await Promise.all([
          this.deps.pi.command(pane.id, { type: 'get_state' }, 8_000),
          this.deps.pi.command(pane.id, { type: 'get_available_models' }, 8_000),
          this.deps.pi.command(pane.id, { type: 'get_available_thinking_levels' }, 8_000)
        ])
        const state = (stateRes?.data ?? {}) as {
          model?: { provider?: string; id?: string }
          thinkingLevel?: string
        }
        const models = ((modelsRes?.data?.models ?? []) as Array<{
          provider?: string
          id?: string
          name?: string
          reasoning?: boolean
        }>)
          .filter((model) => model?.provider && model?.id)
          .map((model) => ({
            key: `${model.provider}/${model.id}`,
            name: model.name || String(model.id),
            provider: String(model.provider),
            reasoning: !!model.reasoning
          }))
        const current =
          state.model?.provider && state.model?.id
            ? `${state.model.provider}/${state.model.id}`
            : (pane.model ?? '')
        const model: RemotePaneModel = {
          paneId: pane.id,
          title: pane.title,
          model: current,
          thinking: String(state.thinkingLevel ?? ''),
          levels: ((levelsRes?.data?.levels ?? []) as string[]).map(String),
          models
        }
        return model
      })
    )
    const value: RemoteModels = { panes }
    this.modelsCache = { at: Date.now(), value }
    return value
  }

  private async selectModel(paneId: string, key: string): Promise<void> {
    if (!this.registry.get(paneId)) throw new Error('该对话未在电脑上打开')
    const index = key.indexOf('/')
    if (index <= 0 || index === key.length - 1) throw new Error('模型标识应为 provider/modelId')
    const provider = key.slice(0, index)
    const modelId = key.slice(index + 1)
    const response = await this.deps.pi.command(paneId, { type: 'set_model', provider, modelId }, 20_000)
    if (response && response.success === false) throw new Error(String(response.error ?? '切换模型失败'))
    this.registry.patch(paneId, { model: key })
    this.modelsCache = null
  }

  private async selectThinking(paneId: string, level: string): Promise<void> {
    if (!this.registry.get(paneId)) throw new Error('该对话未在电脑上打开')
    const allowed = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    if (!allowed.includes(level)) throw new Error('未知的思考等级')
    const response = await this.deps.pi.command(paneId, { type: 'set_thinking_level', level }, 15_000)
    if (response && response.success === false) throw new Error(String(response.error ?? '切换思考等级失败'))
    this.modelsCache = null
  }

  /** 只允许项目列表里的路径，避免手机传任意目录让主进程序扫描磁盘 */
  private async resolveProjectPath(raw: unknown): Promise<string> {
    const projects = await this.deps.listProjects()
    const wanted = String(raw ?? '').trim()
    if (wanted) {
      const hit = projects.find((project) => project.path === wanted)
      if (hit) return hit.path
    }
    const pane = this.registry.list()[0]
    if (pane && projects.some((project) => project.path === pane.projectPath)) return pane.projectPath
    return projects.find((project) => !project.archived)?.path ?? ''
  }

  private async capabilities(rawProjectPath: unknown): Promise<RemoteCapabilities> {
    const projectPath = await this.resolveProjectPath(rawProjectPath)
    const [snapshot, settings] = await Promise.all([
      listCapabilities(projectPath || undefined),
      this.deps.loadSettings()
    ])
    const items: RemoteCapabilityItem[] = []
    for (const skill of snapshot.skills) {
      items.push({
        kind: 'skill',
        id: skill.path,
        name: skill.name,
        detail: skill.description || '',
        enabled: skill.enabled,
        scope: skill.scope
      })
    }
    for (const plugin of snapshot.plugins) {
      items.push({
        kind: 'plugin',
        id: plugin.path,
        name: plugin.name,
        detail: plugin.description || '',
        enabled: plugin.enabled,
        scope: plugin.scope
      })
    }
    for (const server of snapshot.mcp) {
      items.push({
        kind: 'mcp',
        id: server.name,
        name: server.name,
        detail: server.url || server.command || '',
        enabled: server.enabled,
        scope: server.scope
      })
    }
    for (const tool of snapshot.tools) {
      items.push({
        kind: 'tool',
        id: tool.name,
        name: tool.name,
        detail: tool.tag || tool.description || '',
        enabled: tool.enabled,
        scope: 'user'
      })
    }
    return {
      categories: {
        skills: settings.enableSkills,
        plugins: settings.enablePlugins,
        mcp: settings.enableMcp
      },
      items,
      projectPath
    }
  }

  private async setCapability(input: {
    kind: RemoteCapabilityKind
    id: string
    scope: 'user' | 'project'
    enabled: boolean
    projectPath: string
  }): Promise<RemoteCapabilities> {
    const projectPath = await this.resolveProjectPath(input.projectPath)
    if (input.kind === 'tool') await setToolEnabled(input.id, input.enabled, projectPath || undefined)
    else {
      await setCapabilityEnabled(
        { kind: input.kind, id: input.id, scope: input.scope, enabled: input.enabled },
        projectPath || undefined
      )
    }
    return this.capabilities(projectPath)
  }

  private async remoteSettings(): Promise<RemoteSettings> {
    const settings = await this.deps.loadSettings()
    return {
      theme: settings.theme,
      sendKey: settings.sendKey,
      showThinking: settings.showThinking,
      expandTools: settings.expandTools,
      enableSkills: settings.enableSkills,
      enablePlugins: settings.enablePlugins,
      enableMcp: settings.enableMcp,
      permissions: { ...this.config.permissions }
    }
  }

  /**
   * 手机端改设置。刻意只认这几个字段：其它（piCommand、localServices、远端隧道…）
   * 一旦被远程改错，手机和电脑可能同时失联，只能回到机器前救。
   */
  private async updateRemoteSettings(patch: Partial<RemoteSettings>): Promise<RemoteSettings> {
    const next: Partial<AppSettings> = {}
    if (patch.theme === 'light' || patch.theme === 'dark' || patch.theme === 'system') next.theme = patch.theme
    if (patch.sendKey === 'enter' || patch.sendKey === 'ctrl-enter') next.sendKey = patch.sendKey
    if (typeof patch.showThinking === 'boolean') next.showThinking = patch.showThinking
    if (typeof patch.expandTools === 'boolean') next.expandTools = patch.expandTools
    if (typeof patch.enableSkills === 'boolean') next.enableSkills = patch.enableSkills
    if (typeof patch.enablePlugins === 'boolean') next.enablePlugins = patch.enablePlugins
    if (typeof patch.enableMcp === 'boolean') next.enableMcp = patch.enableMcp
    const saved = Object.keys(next).length > 0 ? await this.deps.saveSettings(next) : null
    if (patch.permissions) {
      // 手机只能收紧、不能提权：文件与终端必须由用户在电脑上打开
      const current = this.config.permissions
      this.config.permissions = {
        manage: patch.permissions.manage === true,
        files: current.files === true && patch.permissions.files === true,
        terminal: current.terminal === true && patch.permissions.terminal === true
      }
      await this.deps.saveSettings({ remote: { ...this.config } })
    }
    // 桌面渲染层的主题、发送键等立刻跟上
    if (saved) this.deps.send('app:settings', saved)
    return this.remoteSettings()
  }

  // ——— 第二批：项目面 ——
  //
  // 手机能读写的范围严格限定在「项目列表里的目录」以内：
  // 任何路径先过 assertProjectPath，越界一律拒绝 —— 不靠前端传什么就信什么。

  /** Windows 上大小写不敏感，比较前先归一 */
  private static samePath(a: string, b: string): boolean {
    return normalize(a).toLowerCase() === normalize(b).toLowerCase()
  }

  private async assertProjectPath(raw: unknown, allowRoot = false): Promise<{ path: string; root: string }> {
    const wanted = normalize(String(raw ?? '').trim())
    if (!wanted) throw new Error('缺少路径')
    if (!isAbsolute(wanted)) throw new Error('路径必须是绝对路径')
    const projects = await this.deps.listProjects()
    const hit = projects.find((project) => isPathInside(wanted, project.path))
    if (!hit) throw new Error('只能操作项目目录里的文件')
    if (!allowRoot && RemoteManager.samePath(wanted, hit.path)) throw new Error('这是项目根目录，不能这样操作')
    return { path: wanted, root: hit.path }
  }

  /** 空路径 → 项目根列表；否则列目录 */
  /**
   * 「绑定磁盘文件夹」的目录浏览：只读文件夹名，不读任何文件内容。
   * 空路径返回起始页（用户目录 / 桌面 / 文档 / 下载 / 各盘符）。
   */
  private async dirs(rawPath: unknown): Promise<RemoteDirListing> {
    const wanted = String(rawPath ?? '').trim()
    if (!wanted) return { path: '', entries: RemoteManager.startPlaces() }
    if (!isAbsolute(wanted)) throw new Error('需要绝对路径，例如 E:\\work\\demo')
    const target = normalize(wanted)
    const info = await stat(target).catch(() => null)
    if (!info) throw new Error('这个目录不存在了')
    if (!info.isDirectory()) throw new Error('这个路径是文件，不是文件夹')
    const dirents = await readdir(target, { withFileTypes: true }).catch(() => null)
    if (!dirents) throw new Error('系统不允许读取这个目录')
    const entries: RemoteDirEntry[] = []
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue
      if (RemoteManager.hiddenDir(dirent.name)) continue
      entries.push({ name: dirent.name, path: join(target, dirent.name) })
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    const parent = dirname(target)
    return { path: target, parent: parent === target ? undefined : parent, entries }
  }

  /** 在当前目录下新建文件夹，回最新列表，手机端建完就能直接进去 */
  private async makeDir(rawDir: unknown, rawName: unknown): Promise<RemoteDirListing> {
    const dir = String(rawDir ?? '').trim()
    const name = String(rawName ?? '').trim()
    if (!isAbsolute(dir)) throw new Error('需要绝对路径')
    if (!name) throw new Error('名称不能为空')
    if (name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name)) {
      throw new Error('名称里不能有 \\ / : * ? " < > | 这些字符')
    }
    if (name.length > 80) throw new Error('名称太长了，80 个字以内')
    const target = normalize(dir)
    const info = await stat(target).catch(() => null)
    if (!info?.isDirectory()) throw new Error('要建在哪一级？先进入一个目录')
    try {
      await mkdir(join(target, name))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') throw new Error('这里已经有一个同名文件夹了')
      throw new Error(`新建失败：${(error as Error).message}`)
    }
    return this.dirs(target)
  }

  /** 把一个已存在的文件夹登记成项目；桌面渲染进程那边加完，侧边栏立刻就有 */
  private async createProject(input: { path?: unknown; name?: unknown }): Promise<RemoteProjectInfo> {
    const wanted = String(input?.path ?? '').trim()
    if (!wanted) throw new Error('缺少文件夹路径')
    if (!isAbsolute(wanted)) throw new Error('需要绝对路径，例如 E:\\work\\demo')
    const target = normalize(wanted)
    const info = await stat(target).catch(() => null)
    if (!info) throw new Error('这个文件夹不存在，先把路径建出来')
    if (!info.isDirectory()) throw new Error('这个路径是文件，不是文件夹')
    const name = String(input?.name ?? '').trim().slice(0, 60)
    return this.deps.createProject(target, name || undefined)
  }

  /** 起始页：常用位置 + 盘符；只放确实存在的 */
  private static startPlaces(): RemoteDirEntry[] {
    const places: RemoteDirEntry[] = []
    const seen = new Set<string>()
    const push = (name: string, path: string, hint?: string): void => {
      if (!path || !existsSync(path)) return
      const key = normalize(path).toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      places.push({ name, path, hint })
    }
    // 走 Electron 的 known folders：桌面/文档被 OneDrive 重定向时也能拿到真路径
    const known = (key: 'home' | 'desktop' | 'documents' | 'downloads'): string => {
      try {
        return app.getPath(key)
      } catch {
        return ''
      }
    }
    const home = known('home') || homedir()
    push('用户目录', home)
    push('桌面', known('desktop'), '常用')
    push('文档', known('documents'), '常用')
    push('下载', known('downloads'), '常用')
    if (process.platform === 'win32') {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const root = `${letter}:\\`
        if (existsSync(root)) places.push({ name: root, path: root, hint: '磁盘' })
      }
    } else {
      push('根目录', '/')
    }
    return places
  }

  /** 目录浏览时藏掉这些：系统目录、隐藏目录（.git 之类），免得翻半天点不动 */
  private static hiddenDir(name: string): boolean {
    if (name.startsWith('.') || name.startsWith('$')) return true
    return name === 'System Volume Information' || name === 'node_modules'
  }

  private async listFiles(rawPath: unknown): Promise<RemoteFileList> {
    const wanted = String(rawPath ?? '').trim()
    if (!wanted) {
      const projects = await this.deps.listProjects()
      const entries: RemoteFileEntry[] = projects
        .filter((project) => !project.archived)
        .map((project) => ({
          name: project.name || basename(project.path),
          path: project.path,
          dir: true,
          size: 0,
          mtime: 0
        }))
      return { path: '', entries }
    }
    const { path, root } = await this.assertProjectPath(wanted, true)
    const info = await stat(path).catch(() => null)
    if (!info?.isDirectory()) throw new Error('这个目录不存在')
    const dirents = await readdir(path, { withFileTypes: true })
    const entries: RemoteFileEntry[] = []
    for (const dirent of dirents) {
      const full = join(path, dirent.name)
      let size = 0
      let mtime = 0
      if (!dirent.isDirectory()) {
        const fileInfo = await stat(full).catch(() => null)
        size = fileInfo?.size ?? 0
        mtime = fileInfo?.mtimeMs ?? 0
      }
      entries.push({ name: dirent.name, path: full, dir: dirent.isDirectory(), size, mtime })
    }
    // 目录在前，再按名字排序：手机上翻项目目录最常用的就是这两条
    entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'zh') : a.dir ? -1 : 1))
    const parent = RemoteManager.samePath(path, root) ? undefined : dirname(path)
    return { path, root, parent, entries }
  }

  /** 文本预览：超过上限只读前一段并标记 truncated，避免手机把大文件整个吞下去 */
  private async readTextFile(rawPath: unknown): Promise<RemoteFileContent> {
    const { path } = await this.assertProjectPath(rawPath)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new Error('这个文件不存在')
    const limit = 512 * 1024
    const buffer = await readFile(path)
    const slice = buffer.subarray(0, limit)
    const binary = slice.includes(0)
    return {
      path,
      name: basename(path),
      size: info.size,
      mtime: info.mtimeMs,
      text: binary ? '' : slice.toString('utf8'),
      binary,
      truncated: buffer.length > limit
    }
  }

  private async writeTextFile(rawPath: unknown, content: string): Promise<RemoteFileContent> {
    const { path } = await this.assertProjectPath(rawPath)
    const info = await stat(path).catch(() => null)
    if (info && !info.isFile()) throw new Error('目标不是文件')
    try {
      await writeFile(path, content, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // Windows 保留名（nul/con/aux）会以 EPERM 冒出来，原始报错手机上看不懂
      if (code === 'EPERM' || code === 'EACCES') {
        throw new Error('写不进去：文件被占用，或者名字是 Windows 不允许的（如 nul、con、aux）')
      }
      throw error
    }
    return this.readTextFile(path)
  }

  private async makeDirectory(rawPath: unknown): Promise<void> {
    const { path } = await this.assertProjectPath(rawPath)
    await mkdir(path, { recursive: true })
  }

  private async renameEntry(rawPath: unknown, name: string): Promise<RemoteFileList> {
    const { path, root } = await this.assertProjectPath(rawPath)
    const clean = name.trim()
    if (!clean || /[\\/]/u.test(clean) || clean === '.' || clean === '..') throw new Error('文件名不合法')
    const target = join(dirname(path), clean)
    if (!isPathInside(target, root)) throw new Error('只能改项目目录里的文件')
    if (existsSync(target) && !RemoteManager.samePath(target, path)) throw new Error('同名文件已存在')
    await rename(path, target)
    return this.listFiles(dirname(path))
  }

  /** 删除走回收站，和电脑上一致，误删还能捞回来 */
  private async deleteEntry(rawPath: unknown): Promise<void> {
    const { path } = await this.assertProjectPath(rawPath)
    if (!existsSync(path)) throw new Error('这个条目已经不在了，刷新一下看看')
    await shell.trashItem(normalize(path))
  }

  /** 下载：只回文件信息，真正的字节流由 server 直出 */
  private async downloadInfo(rawPath: unknown): Promise<{ file: string; name: string; mime: string; size: number }> {
    const { path } = await this.assertProjectPath(rawPath)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new Error('这个文件不存在')
    return { file: path, name: basename(path), mime: mimeOf(path), size: info.size }
  }

  /** 上传：multipart 太重，直接收原始字节，文件名走查询参数 */
  private async saveUpload(rawDir: unknown, name: string, data: Buffer): Promise<RemoteFileEntry> {
    const { path, root } = await this.assertProjectPath(rawDir, true)
    const clean = name.trim().replace(/[\\/]+/gu, '_')
    if (!clean || clean === '.' || clean === '..') throw new Error('文件名不合法')
    const target = join(path, clean)
    if (!isPathInside(target, root)) throw new Error('只能写项目目录里的文件')
    if (data.length > 64 * 1024 * 1024) throw new Error('单个文件不能超过 64MB')
    await writeFile(target, data)
    return { name: clean, path: target, dir: false, size: data.length, mtime: Date.now() }
  }

  private async prompt(
    paneId: string,
    text: string,
    images: RemoteImageInput[] = [],
    options: { interrupt?: boolean; queue?: boolean } = {}
  ): Promise<'direct' | 'steer' | 'followUp'> {    if (!this.registry.get(paneId)) throw new Error('该对话未在电脑上打开')
    if (options.interrupt) {
      // 手机端「打断这一轮、马上说下一句」：先 abort 再发。
      // abort 返回时 pi 一般已经收敛（agent_settled 先到），这里再等一小会儿兜底，
      // 真等不到就直接发 —— 后面撞 already processing 会补 followUp 排队托底。
      await this.abort(paneId)
      for (let i = 0; i < 12; i += 1) {
        const pane = this.registry.get(paneId)
        if (!pane || !pane.streaming) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    const command: PiRecord = { type: 'prompt', message: text }
    if (images.length) command.images = images
    // queue（默认行为）：不打断，让 pi 把这条作为 steer 插话排在当前工具批次之后。
    // pi 只在真在跑时看这个字段，空闲时忽略，所以单纯「排队」不需要先 abort。
    if (options.queue) command.streamingBehavior = 'steer'
    // 带图时 pi 要先按模型限制缩放，给足时间
    let response = await this.deps.pi.command(paneId, command, images.length ? 90_000 : 30_000)
    let mode: 'direct' | 'steer' | 'followUp' = options.queue ? 'steer' : 'direct'
    // 电脑上可能正跑着上一轮（手机看到的 streaming 与 pi 真实状态未必同步），
    // pi 会以 "Agent is already processing" 直接拒掉。补上 streamingBehavior 排队重发。
    if (response && response.success === false && /already processing/iu.test(String(response.error ?? ''))) {
      response = await this.deps.pi.command(paneId, { ...command, streamingBehavior: 'followUp' }, 30_000)
      mode = 'followUp'
    }
    if (response && response.success === false) throw new Error(String(response.error ?? 'pi 拒绝了该消息'))
    this.registry.patch(paneId, { streaming: true, status: 'thinking' })
    void this.pushPane(paneId)
    return mode
  }

  private async abort(paneId: string): Promise<void> {
    if (!this.registry.get(paneId)) return
    this.aborting.add(paneId)
    // 兜底：万一 pi 没在 10 秒内收敛（命令丢了、进程卡住），把标记清掉，
    // 否则后续真实的失败会被当成「用户中止」而静默。
    setTimeout(() => this.aborting.delete(paneId), 10_000)
    // pi 的 abort 会打断进行中的流和退避重试，并等 agent 真正 idle 才返回；
    // 收尾（streaming=false）由 agent_settled 完成。这里**不要**再 patch 状态：
    // 命令返回时 agent_settled 往往已经先到，补一次「生成中」会把界面重新点亮。
    await this.deps.pi.command(paneId, { type: 'abort' }, 10_000).catch(() => undefined)
  }

  private respondUi(paneId: string, payload: PiRecord): void {
    if (!this.registry.get(paneId)) return
    this.deps.pi.respondUi(paneId, payload)
  }

  private async pair(
    code: string,
    name: string,
    clientId?: string
  ): Promise<{ device: RemoteDeviceInfo; token: string } | null> {
    if (!this.config.enabled) return null
    if (Date.now() > this.codeExpiresAt) return null
    const expected = Buffer.from(this.code)
    const actual = Buffer.from(code)
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
    const created = await this.devices.create(name, clientId)
    this.rotateCode()
    void this.pushStatus()
    return created
  }

  async dispose(): Promise<void> {
    this.tunnel.stop()
    this.ngrok.stop()
    await this.sakura.stop()
    this.sign.dispose()
    this.terminal.dispose()
    if (this.probeTimer) {
      clearTimeout(this.probeTimer)
      this.probeTimer = null
    }
    await this.server.stop()
  }
}
