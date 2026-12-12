export type ThemeMode = 'light' | 'dark' | 'system'
export type Density = 'comfortable' | 'compact' | 'cozy'

export interface Project {
  id: string
  path: string
  name: string
  addedAt: number
  lastOpenedAt: number
  /** 归档后从「项目与对话」中隐藏，但保留文件夹与会话记录 */
  archived?: boolean
}

export interface SessionSummary {
  id: string
  file: string
  cwd: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  tokens: number
  cost: number
  model?: string
  provider?: string
  preview?: string
  /** 由时间回溯产生时，记录来源会话文件；用于给同一来源的分支连续编号 */
  parentSession?: string
}

export interface DeleteProjectResult {
  projects: Project[]
  sessions: SessionSummary[]
  /** 成功移入回收站的会话文件数 */
  trashedSessions: number
}

export interface DeleteSessionsResult {
  sessions: SessionSummary[]
  /** 成功移入回收站的会话文件数 */
  trashed: number
}

/** 时间回溯：从某条消息处分叉出一个新的会话文件 */
export interface SessionForkRequest {
  sessionFile: string
  /** 被点击的消息角色；用户消息回溯到它之前，助手消息回溯到它之后 */
  role: 'user' | 'assistant'
  /** 消息的 message.timestamp（毫秒），与 JSONL 中的值一致 */
  timestamp: number
  /** 文本兜底：刚发出的本地乐观消息时间戳可能还没落盘 */
  text?: string
}

export interface SessionForkResult {
  file: string
  id: string
  cwd: string
  /** 新分支在侧栏与标签页显示的标题（「原标题 · 回溯 N」） */
  title: string
  /** 回溯到用户提问前时返回原提问文本，用于回填输入框 */
  prompt?: string
  /** 新分支包含的条目数 */
  entries: number
}

/** 重命名会话：已打开的会话交给 pi 追加，未打开的直接写会话文件 */
export interface SessionRenameRequest {
  sessionFile: string
  name: string
  paneId?: string
}

export interface UsagePoint {
  date: string
  tokens: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

export interface UsageReport {
  points: UsagePoint[]
  totalTokens: number
  totalCost: number
  last7Days: number
  peak: number
}

export interface ModelCost {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/**
 * 单模型的自动压缩阈值，写入 pi settings.json 的 `compaction.modelOverrides`。
 * 留空表示跟随 pi 的全局 `compaction.reserveTokens` / `keepRecentTokens`。
 */
export interface ModelCompactionOverride {
  /** 上下文剩余多少 tokens 时触发压缩（pi 默认 16384） */
  reserveTokens?: number
  /** 压缩时保留的最近 tokens（pi 默认 20000） */
  keepRecentTokens?: number
}

/** 采样参数，合并进每次请求体；只对 OpenAI 兼容 API 生效 */
export interface ModelSampling {
  temperature?: number
  topP?: number
  topK?: number
  minP?: number
}

/** 图片预处理，写入 models.json 的 inputLimits.images.resize */
export interface ModelImageLimits {
  maxWidth?: number
  maxHeight?: number
  /** base64 编码后的最大字节数 */
  maxBytes?: number
  jpegQuality?: number
}

export interface ModelInfo {
  key: string
  id: string
  name: string
  provider: string
  api: string
  reasoning: boolean
  contextWindow: number
  maxTokens: number
  input: string[]
  cost: ModelCost
  /** models.json 中的 samplingParams（仅保留常用四项） */
  sampling?: ModelSampling
  /** models.json 中的 inputLimits.images.resize */
  imageLimits?: ModelImageLimits
  /** pi settings.json 中的 compaction.modelOverrides */
  compaction?: ModelCompactionOverride
  /** models.json 中的 thinkingLevelMap；null 表示显式标记为不支持（pi 会从等级列表里去掉） */
  thinkingLevelMap?: Record<string, string | null>
  /** 是否来自 models.json（否则是 pi 内置目录里的模型） */
  fromFile?: boolean
}

/**
 * 本地模型服务的启动配置。保存在 Pi Studio 自己的 settings.json 中，
 * 不写进 pi 的 models.json，避免污染 pi 的配置结构。
 */
export interface LocalServiceConfig {
  /** 启动命令或脚本路径；可带参数，例如 `llama-server -m model.gguf --port 8080` */
  script: string
  /** 执行启动命令的工作目录 */
  cwd?: string
  /** 健康检查地址，留空则使用 `<baseUrl>/models` */
  healthUrl?: string
  /** 启动后等待服务就绪的最长时间（毫秒） */
  readyTimeout: number
  /** 服务离线时（例如使用该 provider 新建对话）自动执行启动脚本 */
  autoStart: boolean
  /** 退出 Pi Studio 时结束该服务 */
  stopOnExit: boolean
  /** 可选的停止脚本；留空则直接结束启动进程的进程树 */
  stopScript?: string
}

export type LocalServiceState = 'stopped' | 'starting' | 'online' | 'offline' | 'error'

export interface LocalServiceStatus {
  providerId: string
  state: LocalServiceState
  /** 由 Pi Studio 拉起的进程是否仍在运行 */
  running: boolean
  /** 健康检查是否通过 */
  online: boolean
  pid?: number
  startedAt?: number
  checkedAt: number
  /** 实际执行的启动命令（无窗口 shell 的完整命令行） */
  command?: string
  /** 最近一次启动/停止的输出尾部 */
  log?: string
  error?: string
}

export interface ProviderProbe {
  ok: boolean
  status?: number
  latencyMs?: number
  models: string[]
  error?: string
}

/** 单个思考等级的探测结果：真的发一次极小请求，看端点接不接受这个 reasoning_effort */
export interface ThinkingLevelProbe {
  level: string
  /** 实际发出去的值（OpenAI 兼容 API 的 reasoning_effort） */
  value: string
  /** accepted = 端点接受；rejected = 明确拒绝（4xx）；unknown = 超时/网络等问题，判不了 */
  verdict: 'accepted' | 'rejected' | 'unknown'
  status?: number
  latencyMs?: number
  /** 拒绝时端点返回的原因原文（截断） */
  error?: string
}

export interface ThinkingProbeReport {
  ok: boolean
  /** 基线请求（不带 reasoning_effort）能否跑通；跑不通就不必逐档试 */
  baseline?: { ok: boolean; status?: number; latencyMs?: number; error?: string }
  levels: ThinkingLevelProbe[]
  /** 整体失败原因（如没有该 provider、缺 key、基线就被拒） */
  error?: string
}

export interface ProviderDraft {
  id: string
  name?: string
  baseUrl: string
  /** pi 的 api 类型，如 openai-completions / anthropic-messages */
  api: string
  /** 新的 API Key；留空表示保留原值 */
  apiKey?: string
  /** 是否清除已保存的 apiKey */
  clearApiKey?: boolean
  /** 本地服务配置；null 表示这是一个远程 API provider */
  local: LocalServiceConfig | null
}

export interface ModelDraft {
  id: string
  name?: string
  reasoning: boolean
  input: string[]
  contextWindow: number
  maxTokens: number
  cost: ModelCost
  /** 采样参数；未提供的键不写入，空对象表示清除已有参数 */
  sampling?: ModelSampling
  /** 图片预处理；空对象表示清除已有设置 */
  imageLimits?: ModelImageLimits
  /** 自动压缩阈值；空对象表示删除该模型的覆盖项 */
  compaction?: ModelCompactionOverride
  /**
   * 思考等级映射：等级 → 原样发给模型服务的值（OpenAI 兼容 API 即 `reasoning_effort`）。
   * 值为 null 表示「这个等级明确不支持」，pi 会把它从可选列表里去掉；
   * 只有 xhigh / max 需要显式配置才会出现在 pi 的等级列表里。
   * 全部为空则删除 models.json 中的该字段。
   */
  thinkingLevelMap?: Record<string, string | null>
}

export interface ProviderConfig {
  id: string
  name?: string
  baseUrl: string
  api: string
  /** 是否已在 models.json 中配置 apiKey（不返回密钥明文） */
  hasApiKey: boolean
  /** 是否来自 models.json（否则是 pi 内置 provider） */
  fromFile: boolean
  /** 本地服务启动配置（存在即视为本地模型服务） */
  local?: LocalServiceConfig
  models: ModelInfo[]
}

export interface PiInfo {
  command: string
  version: string
  configDir: string
  sessionDir: string
  modelsFile: string
  settingsFile: string
  reachable: boolean
  error?: string
  /** pi settings.json 中的默认 provider / model */
  defaultProvider?: string
  defaultModel?: string
  /** pi 的全局自动压缩设置，用作模型表单里的占位值与「跟随全局」提示 */
  compaction?: { enabled: boolean; reserveTokens: number; keepRecentTokens: number }
}

export interface SkillInfo {
  name: string
  description: string
  path: string
  scope: 'user' | 'project'
  dir: string
  /** 单个技能的开关状态；分类总开关关闭时不改写该值 */
  enabled: boolean
}

/** pi 扩展（Extensions）即「插件」：注册工具、命令与生命周期钩子的 TypeScript 模块 */
export interface PluginInfo {
  name: string
  description?: string
  /** 扩展文件，或含 index.ts/index.js 的目录 */
  path: string
  /** 目录型扩展的根目录；单文件扩展为 undefined。删除时以它为准 */
  dir?: string
  scope: 'user' | 'project'
  enabled: boolean
}

export interface McpServerInfo {
  name: string
  scope: 'user' | 'project'
  command?: string
  url?: string
  enabled: boolean
}

/**
 * 单个会话的工具配置。
 * 只有显式开启的会话才会留下记录；关闭后整条记录会被删除，回落到全局默认工具。
 */
export interface SessionToolProfile {
  enabled: boolean
  /** 该会话启用的内置工具名（只接受 pi 内置工具，插件/MCP 工具仍由能力开关控制） */
  tools: string[]
  updatedAt?: number
}

export interface SessionToolSetRequest {
  /** 会话记录文件（.jsonl 绝对路径），作为配置归属键 */
  sessionFile: string
  /** false 表示删除该会话配置，使用全局默认 */
  enabled: boolean
  tools: string[]
}

export type CapabilityKind = 'skill' | 'plugin' | 'mcp'

/** 单个能力的开关目标；id 分别是技能目录 / 扩展路径 / MCP 服务名 */
export interface CapabilityTarget {
  kind: CapabilityKind
  id: string
  scope: 'user' | 'project'
  enabled: boolean
}

/** 删除单个能力：技能目录 / 插件文件或目录 / MCP 服务名 */
export interface CapabilityDeleteTarget {
  kind: CapabilityKind
  id: string
  scope: 'user' | 'project'
  /** 仅用于界面提示文案 */
  name?: string
}

/**
 * pi 自带的内置工具。
 * pi 的 `dist/core/tools` 只提供 read/bash/powershell/edit/write/grep/find/ls 八个，
 * 另有两个由内置扩展注册、默认关闭的工具（codemode/tool_search）。
 * 其它工具（联网、抓取、任务清单等）不在 pi 内，只能来自插件或 MCP 服务。
 */
export interface BuiltinToolInfo {
  name: string
  description: string
  tag: string
  /** 是否为 pi 的默认工具（read/bash/edit/write） */
  defaultEnabled: boolean
  /** 按 pi settings.json 的 defaultTools 解析出的当前启用状态 */
  enabled: boolean
  /** builtin = pi 内置；extension = 内置扩展提供、默认关闭 */
  source: 'builtin' | 'extension'
}

export interface CapabilitySnapshot {
  skills: SkillInfo[]
  plugins: PluginInfo[]
  mcp: McpServerInfo[]
  tools: BuiltinToolInfo[]
}

export type ContextDocKind = 'system' | 'append' | 'agents'

/** 会被 pi 自动注入会话上下文的 Markdown 文档 */
export interface ContextDocInfo {
  id: string
  kind: ContextDocKind
  label: string
  path: string
  scope: 'user' | 'project' | 'ancestor'
  exists: boolean
  /** 是否允许在 Pi Studio 中编辑（上级目录的 AGENTS.md 只读） */
  editable: boolean
  /** 当前是否会被 pi 加载（项目级 SYSTEM.md 会覆盖用户级） */
  active: boolean
  content: string
  bytes: number
  updatedAt?: number
}

export interface ContextDocsSnapshot {
  docs: ContextDocInfo[]
  agentDir: string
  projectPath?: string
}

export interface ContextSaveRequest {
  path: string
  content: string
  projectPath?: string
}

export interface SystemPromptSection {
  name: string
  label: string
  content: string
}

export interface SystemToolPrompt {
  name: string
  description: string
  parameters?: unknown
}

/** 从当前 pi 会话回放的系统提示词与工具声明（只读快照） */
export interface SystemPromptSnapshot {
  sections: SystemPromptSection[]
  tools: SystemToolPrompt[]
  sessionFile?: string
  capturedAt: number
}

/**
 * 手机接入：Pi Studio 在本机起一个只用于遥控的 HTTP 服务，
 * 手机浏览器通过配对码换取设备 token，再经 SSE 接收事件。
 */
export interface RemoteConfig {
  enabled: boolean
  /** 本地监听端口；0 表示每次启用时随机分配 */
  port: number
  /** 公网接入方式：关闭 / Cloudflare 快速隧道 / Cloudflare 固定隧道 / ngrok / 樱花 frp / 手动反代地址 */
  tunnel: 'off' | 'cloudflared' | 'named' | 'ngrok' | 'sakura' | 'custom'
  /** 固定隧道（named）在 Cloudflare Zero Trust 里生成的 token；属于凭据，只存本机 */
  tunnelToken: string
  /** 固定隧道对外域名，例如 https://pi.example.com */
  fixedUrl: string
  /** 手动模式展示给手机的公网地址（frp、Tailscale、自建反代等） */
  customUrl: string
  /** 同时监听 0.0.0.0，让同一 WiFi 下的手机用局域网地址直连（仍需要配对码） */
  listenLan: boolean
  /** cloudflared 路径，留空时先查 PATH 再查应用数据目录 */
  cloudflaredPath: string
  /** ngrok authtoken（免费账号自带一个静态域名） */
  ngrokToken: string
  /** ngrok 静态域名，例如 xxx-yyy.ngrok-free.app */
  ngrokDomain: string
  /** ngrok 路径，留空时先查 PATH 再查应用数据目录 */
  ngrokPath: string
  /** 樱花 frp 访问密钥（面板「用户信息 → 账号信息」，16 位或 32 位字母数字） */
  sakuraToken: string
  /** 要托管的樱花隧道 ID，多条用半角逗号分隔 */
  sakuraTunnelId: string
  /** 樱花隧道对外地址，留空时按节点域名 + 远程端口自动拼 */
  sakuraUrl: string
  /** 樱花定制的 frpc 路径，留空时先查 PATH 再查应用数据目录 */
  sakuraFrpcPath: string
  /** 每天自动签到 */
  sakuraSignin: boolean
  /** 签到时间，HH:mm */
  sakuraSigninAt: string
  /** 最近一次签到成功的时间戳 */
  sakuraSigninLast: number
  /** 最近一次「尝试」签到的时间戳（成功失败都算，用来证明定时任务确实跑了） */
  sakuraSigninLastTry: number
  /** 最近一次签到的结果文案 */
  sakuraSigninResult: string
  /**
   * 上面那份文案是哪天写的（YYYY-MM-DD）。
   * 界面重启后内存里的状态是空的，会拿落盘文案兜底：不记天就会把上周的「今天已签到」当成今天的。
   */
  sakuraSigninResultDay: string
  /**
   * 手机端能做什么。默认只放开管理面，文件与终端要用户在电脑上显式打开：
   * 手机丢了相当于把整台机器的执行权一起丢了，所以不默认全开。
   */
  permissions: RemotePermissions
}

export interface RemotePermissions {
  /** 管理面：会话改名/删除/分叉、切模型与思考等级、技能插件开关、改设置 */
  manage: boolean
  /** 项目面：浏览项目目录、读文件、写文件（第二批） */
  files: boolean
  /** 执行面：手机上的完整 shell（第三批） */
  terminal: boolean
}

export interface SakuraAccount {
  id: number
  name: string
  speed: string
  group: string
  realname: boolean
  /** 今日已消耗 / 剩余总流量，单位字节 */
  trafficUsed: number
  trafficLeft: number
  signed: boolean
  signDays: number
  signTraffic: number
  lastSign: number
}

export interface SakuraTunnel {
  id: number
  name: string
  type: string
  node: number
  online: boolean
  status: number
  statusReason: string
  remote: string
  localPort: number
  /** 节点域名 + 远程端口拼出的对外地址，拿不到节点信息时为空 */
  url: string
}

export interface SakuraSignStatus {
  state: 'idle' | 'running' | 'waiting' | 'done' | 'error'
  message: string
  /** 最近一次签到成功的时间戳，0 表示还没有记录 */
  lastAt: number
  /** 最近一次尝试签到的时间戳，0 表示这次启动还没试过 */
  lastTryAt: number
  /** 下一个定时签到的时间戳，0 表示自动签到没开 */
  nextRunAt: number
  signedToday: boolean
  days: number
  traffic: number
}

/** 设置页「樱花 frp」面板一次拿全部，避免多个 IPC 来回 */
export interface SakuraPanel {
  account: SakuraAccount | null
  tunnels: SakuraTunnel[]
  /** 是否已经拿到过账号信息（用来区分「没填密钥」和「密钥错了」） */
  loaded: boolean
  error: string
  sign: SakuraSignStatus
  /** frpc 是否已就位 */
  frpcReady: boolean
  frpcPath: string
}

export interface RemoteDeviceInfo {
  id: string
  name: string
  createdAt: number
  lastSeenAt: number
}

export interface RemoteStatus {
  enabled: boolean
  port: number
  localUrl: string
  /** 局域网可访问的地址（listenLan 开启时由主进程按网卡枚举） */
  lanUrls: string[]
  publicUrl: string
  tunnel: RemoteConfig['tunnel']
  tunnelState: 'off' | 'starting' | 'online' | 'error'
  tunnelDetail: string
  pairingCode: string
  pairingExpiresAt: number
  devices: RemoteDeviceInfo[]
  /** 当前生效的配置，设置页据此回填表单 */
  config: RemoteConfig
  /** 设置页直接渲染的二维码 data URL */
  qr: string
  error?: string
}

/** 当前对外提供的手机安装包（下载过的优先，没有则用安装包里那份） */
export interface RemoteApkInfo {
  versionName: string
  versionCode: number
  size: number
  builtAt: number
  /** downloaded = 电脑自己下载的（可单独更新）；bundled = 安装包里带的出厂那份 */
  source: 'downloaded' | 'bundled'
}

/** GitHub Release 上那份清单 `pi-remote-latest.json` */
export interface RemoteApkLatest {
  versionName: string
  versionCode: number
  builtAt: number
  size: number
  file: string
  sha256?: string
}

export interface RemoteApkStatus {
  current: RemoteApkInfo | null
  latest: RemoteApkLatest | null
  hasUpdate: boolean
  auto: boolean
  error?: string
}

/** cloudflared 下载进度：source 为空表示正在并发测速选源 */
export interface RemoteDownloadState {
  active: boolean
  source: string
  received: number
  total: number
  /** 字节/秒 */
  speed: number
  error?: string
}

export interface RemotePaneInfo {
  id: string
  title: string
  projectName: string
  projectPath: string
  status: string
  streaming: boolean
  model?: string
  /** 这个对话对应的 pi 会话文件；手机端据此改名/分叉/删除 */
  sessionFile?: string
  updatedAt: number
}

/** 手机端「历史会话」列表：只带渲染需要的字段 */
export interface RemoteSessionInfo {
  id: string
  file: string
  cwd: string
  title: string
  updatedAt: number
  messageCount: number
  model?: string
  preview?: string
}

export interface RemoteProjectInfo {
  id: string
  name: string
  path: string
  archived?: boolean
}

export interface RemoteLibrary {
  projects: RemoteProjectInfo[]
  sessions: RemoteSessionInfo[]
}

/**
 * 手机端「绑定磁盘文件夹」用的目录列表：只列文件夹名，不读文件内容。
 * path 为空串表示在起始页（常用位置 + 盘符）。
 */
export interface RemoteDirListing {
  path: string
  parent?: string
  entries: RemoteDirEntry[]
}

export interface RemoteDirEntry {
  name: string
  path: string
  /** 起始页的条目标注一下落在哪（例如 `C:\` 或 `用户目录`） */
  hint?: string
}

/**
 * 主进程请求桌面渲染进程执行的动作。
 * 手机只能触发「打开已有会话」「新建对话」「关窗口」「重新加载」「加项目」，真正的 pi 进程仍由渲染进程按既有路径拉起。
 */
export interface RemoteUiAction {
  id: string
  action: 'open-session' | 'new-session' | 'close-pane' | 'add-project' | 'reload-pane'
  cwd?: string
  file?: string
  title?: string
  projectId?: string
  /** close-pane / reload-pane：要关掉或重新加载的桌面端对话 */
  paneId?: string
  /** add-project：要绑定成项目的磁盘文件夹（已由主进程确认存在） */
  path?: string
  /** add-project：项目显示名，留空则用文件夹名 */
  name?: string
}

export interface RemoteUiResult {
  id?: string
  ok: boolean
  paneId?: string
  error?: string
}

/**
 * 第 2 层「设备指令」：电脑下指令 → 手机执行 → **回执**。
 * 动作名与 `~/.pi/agent/extensions/phone.ts` 里的工具动作**故意同名**：
 * 那套名字就是协议本身，换传输（调试桥 ↔ 设备通道）时上层用法不变。
 * 上面是「会改变他手机状态的动作」，所以每条都必有回执，不许发完就忘。
 */
export type DeviceCmdAction =
  /** 机型 / 屏幕 / 前台应用：先确认“连的是哪台、屏幕上是什么” */
  | 'info'
  /** 活动窗口的控件树（文本 / 描述 / id / 可点 / 坐标） */
  | 'ui'
  /** 按坐标或按文案点（文案在手机上就地解析，省一次往返） */
  | 'tap'
  | 'long'
  | 'key'
  | 'swipe'
  /** ASCII 走 `input text`；中文走剪贴板 + 粘贴（`input text` 不收非 ASCII） */
  | 'type'
  | 'launch'
  /** logcat 尾巴（要 root；这就是第 1 层「自己上报」替代不了它的地方：它能看别的进程） */
  | 'logs'
  /** 截图（手机自己缩+压成 JPEG，图放在回执的 `image` 里）：浮窗、别人的 App 都不在活动窗口的控件树里，没像素就没法核对 */
  | 'shot'
  /** 一条 root shell。**只有本机控制器能发**（等于把这台手机的 root 交给电脑上的工具） */
  | 'shell'

export interface DeviceCmdArgs {
  x?: number
  y?: number
  /** swipe 的终点（不填则按 dir 算一个默认长度的滑动） */
  x2?: number
  y2?: number
  dir?: 'up' | 'down' | 'left' | 'right'
  /** tap/long：要点的文案（在控件树里找）；type：要输入的文本 */
  text?: string
  key?: string
  pkg?: string
  cmd?: string
  lines?: number
}

/** 电脑 → 手机（SSE 推下去） */
export interface DeviceCmdPush {
  id: string
  action: DeviceCmdAction
  args: DeviceCmdArgs
}

/** 手机 → 电脑（`POST /api/device-result`）。`needsRoot` 把“做不了是因为没授权”与“执行失败”分开 */
export interface DeviceCmdResult {
  id?: string
  ok: boolean
  output?: string
  error?: string
  needsRoot?: boolean
  /** `shot` 的图：base64（不带 `data:` 前缀）的 JPEG。单独一个字段是因为 `output` 有 6 万字的上限，而截了一半的 base64 只能解坏 */
  image?: string
}

/** 本机控制器（`/api/local/*`）列的设备：只列**现在真的连着**的 */
export interface LocalDeviceEntry {
  id: string
  name: string
}

/** 手机端只需要的最小消息结构，由主进程归一化 */
export interface RemoteMessage {
  id: string
  role: 'user' | 'assistant' | 'note'
  text: string
  thinking?: string
  tools?: { id: string; name: string; status: 'running' | 'done' | 'error' }[]
  /** 图片只给站内地址（/api/image/...），不内联 base64，避免轮询时重复传输 */
  images?: string[]
  timestamp: number
  usage?: { input: number; output: number; cost: number }
  noteKind?: string
}

/** 手机端用量页：只要总数与最近几天的点，不下发完整 180 天明细 */
export interface RemoteUsage {
  totalTokens: number
  totalCost: number
  last7Days: number
  peak: number
  points: { date: string; tokens: number; cost: number }[]
}

/** 一个可选的模型，来自 pi 的 `get_available_models`（只在该会话可用时出现） */
export interface RemoteModelEntry {
  /** `provider/modelId`，切换时原样回传 */
  key: string
  name: string
  provider: string
  reasoning: boolean
}

/** 每个打开着的会话当前用的模型、可选模型与可用思考等级 */
export interface RemotePaneModel {
  paneId: string
  title: string
  model: string
  thinking: string
  levels: string[]
  models: RemoteModelEntry[]
}

export interface RemoteModels {
  panes: RemotePaneModel[]
}

export type RemoteCapabilityKind = 'skill' | 'plugin' | 'mcp' | 'tool'

export interface RemoteCapabilityItem {
  kind: RemoteCapabilityKind
  id: string
  name: string
  detail: string
  enabled: boolean
  scope: 'user' | 'project'
}

export interface RemoteCapabilities {
  /** 三个分类总开关（关掉后对应能力整体不加载） */
  categories: { skills: boolean; plugins: boolean; mcp: boolean }
  items: RemoteCapabilityItem[]
  projectPath: string
}

/** 手机端可改的设置项：只开放真正需要远程调整的字段 */
export interface RemoteSettings {
  theme: AppSettings['theme']
  sendKey: AppSettings['sendKey']
  showThinking: boolean
  expandTools: boolean
  /** 技能 / 插件 / MCP 三个分类总开关 */
  enableSkills: boolean
  enablePlugins: boolean
  enableMcp: boolean
  permissions: RemotePermissions
}

// —— 第二批：项目面（文件） ——

/** 目录里的一个条目；path 是绝对路径，手机端只回传它，不自己拼 */
export interface RemoteFileEntry {
  name: string
  path: string
  dir: boolean
  /** 字节数，目录为 0 */
  size: number
  /** 毫秒时间戳；读不到时退化为 0 */
  mtime: number
}

/** 一次目录列表；path 为空表示「项目根列表」 */
export interface RemoteFileList {
  /** 当前目录绝对路径，空串表示正在展示项目列表 */
  path: string
  /** 上一级目录；已经在项目根时为 undefined */
  parent?: string
  /** 当前目录所属项目根（用于显示「回到项目根」） */
  root?: string
  entries: RemoteFileEntry[]
}

/** 文本预览；二进制只回文件信息，让手机端给下载入口 */
export interface RemoteFileContent {
  path: string
  name: string
  size: number
  mtime: number
  /** UTF-8 文本；binary 为 true 时是空串 */
  text: string
  binary: boolean
  /** 超过上限被截断：手机端不允许直接保存，避免把文件后半截写没 */
  truncated: boolean
}

export interface AppSettings {
  theme: ThemeMode
  density: Density
  piCommand: string
  sendKey: 'enter' | 'ctrl-enter'
  showThinking: boolean
  expandTools: boolean
  sidebarCollapsed: boolean
  rightPanelOpen: boolean
  /** 技能分类总开关：关闭后 pi 以 --no-skills 启动，子开关保持原状 */
  enableSkills: boolean
  /** 插件（扩展）分类总开关：关闭后 pi 以 --no-extensions 启动 */
  enablePlugins: boolean
  /** MCP 分类总开关：关闭后 pi 以 --no-mcp 启动 */
  enableMcp: boolean
  /** 关闭窗口时收进系统托盘继续运行（默认关闭：关闭窗口即退出） */
  closeToTray: boolean
  /**
   * 上次实际使用的模型（`provider/modelId`）与思考等级。
   * 新建对话时优先沿用，而不是回到 pi 的默认模型；模型不可达时自动切换。
   */
  lastModel?: string
  lastThinking?: string
  /**
   * 内置工具的逐项开关（Pi Studio 自身保存，不修改 pi 的 defaultTools）。
   * 键为工具名，值是期望状态；启动 pi 时转成 `--tools +name,-name`。
   * 与 pi 当前解析结果一致的项会被移除，避免留下冗余参数。
   */
  toolOverrides: Record<string, boolean>
  /**
   * 本地模型服务的启动脚本配置，按 provider id 保存。
   * 只在 Pi Studio 内使用，pi 的 models.json 保持标准结构。
   */
  localServices: Record<string, LocalServiceConfig>
  /**
   * 会话级工具配置，键为规范化后的会话文件路径。
   * 没有记录的会话使用上面的全局工具设置；关闭会话配置时删除记录。
   */
  sessionTools: Record<string, SessionToolProfile>
  /** 手机接入配置，只存在于 Pi Studio，不写 pi */
  remote: RemoteConfig
}

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  mtime: number
}

export interface FileContent {
  path: string
  content: string
  binary: boolean
  truncated: boolean
  size: number
}

export type PiRecord = Record<string, any>

export interface PiEventEnvelope {
  paneId: string
  event: PiRecord
}

export interface ExtensionUiRequest {
  id: string
  method: 'select' | 'confirm' | 'input' | 'editor' | 'notify' | 'setStatus' | 'setWidget' | 'setTitle' | 'set_editor_text'
  title?: string
  message?: string
  options?: string[]
  placeholder?: string
  prefill?: string
  notifyType?: 'info' | 'warning' | 'error'
  timeout?: number
  statusKey?: string
  statusText?: string
  widgetKey?: string
  widgetLines?: string[]
}

export interface BootstrapData {
  settings: AppSettings
  projects: Project[]
  pi: PiInfo
  providers: ProviderConfig[]
  skills: SkillInfo[]
  plugins: PluginInfo[]
  mcp: McpServerInfo[]
  tools: BuiltinToolInfo[]
  sessions: SessionSummary[]
  usage: UsageReport
  appVersion: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  platform: string
  userDataDir: string
}

export type MenuCommand =
  | 'file.newChat'
  | 'file.openProject'
  | 'file.openFile'
  | 'app.settings'
  | 'view.commandPalette'
  | 'view.toggleSidebar'
  | 'view.toggleBottomPanel'
  | 'view.toggleRightPanel'
  | 'view.theme'
  | 'help.shortcuts'
  | 'help.about'

export interface EnhancePromptRequest {
  /** 输入框里的草稿 */
  text: string
  /** 使用的模型 key（provider/modelId）；缺省时由 pi 决定 */
  model?: string
  /** 在该目录下运行，便于 pi 解析项目级配置 */
  cwd?: string
}

export interface EnhancePromptResult {
  ok: boolean
  /** 增强后的提示词（ok 为 true 时存在） */
  text?: string
  /** 失败原因，直接展示给用户 */
  error?: string
}

export interface WindowApi {
  window: {
    minimize: () => void
    toggleMaximize: () => void
    close: () => void
    isMaximized: () => Promise<boolean>
    onMaximizedChange: (cb: (maximized: boolean) => void) => () => void
  }
  clipboard: {
    /** 写入系统剪贴板（走主进程，不依赖 Web Clipboard 权限） */
    write: (text: string) => Promise<void>
  }
  edit: {
    /** 执行原生编辑命令：剪切 / 复制 / 粘贴 / 全选（右键菜单用） */
    command: (action: 'cut' | 'copy' | 'paste' | 'selectAll') => Promise<void>
  }
  app: {
    bootstrap: () => Promise<BootstrapData>
    openExternal: (url: string) => Promise<void>
    showItemInFolder: (path: string) => Promise<void>
    /** 用系统默认程序打开文件或文件夹；失败时返回错误信息，成功返回空串 */
    openPath: (path: string) => Promise<string>
    pickFolder: (title?: string) => Promise<string | null>
    pickFiles: (title?: string) => Promise<string[]>
    reloadBootstrap: () => Promise<BootstrapData>
    onMenuCommand: (cb: (command: MenuCommand) => void) => () => void
  }
  /** 远程图片：file:// 页面被网络策略拦住，由主进程代取并转成 data URL */
  image: {
    remote: (url: string) => Promise<string>
  }
  projects: {
    add: (path: string) => Promise<Project>
    touch: (id: string) => Promise<void>
    /** 重命名项目：只改 Pi Studio 里显示的名字，不动文件夹 */
    rename: (id: string, name: string) => Promise<Project[]>
    /** 归档/恢复：只影响侧栏显示，不动文件夹与会话 */
    archive: (id: string, archived: boolean) => Promise<Project[]>
    /**
     * 删除项目：只移除侧栏里的项目条目，并把该项目关联的会话记录移入回收站。
     * **不动项目文件夹**（2026-12-09：项目常常是随手选的已有目录，删掉会误删用户的东西）。
     */
    delete: (id: string) => Promise<DeleteProjectResult>
  }
  sessions: {
    list: (projectPath?: string) => Promise<SessionSummary[]>
    usage: (days?: number) => Promise<UsageReport>
    /** 重命名会话：写入 session_info，返回更新后的全量会话 */
    rename: (request: SessionRenameRequest) => Promise<SessionSummary[]>
    /** 删除单个会话记录文件（移入回收站） */
    delete: (file: string) => Promise<SessionSummary[]>
    /** 删除某个工作区（会话文件夹）下的全部会话记录，返回删除后的全量会话 */
    deleteWorkspace: (cwd: string) => Promise<DeleteSessionsResult>
    /** 时间回溯：按消息分叉出一个新的会话 */
    fork: (request: SessionForkRequest) => Promise<SessionForkResult>
  }
  pi: {
    start: (paneId: string, options: { cwd: string; sessionFile?: string; modelKey?: string; thinkingLevel?: string; title?: string }) => Promise<{ sessionId?: string; sessionFile?: string; localWarning?: string }>
    command: (paneId: string, command: PiRecord, timeoutMs?: number) => Promise<PiRecord>
    stop: (paneId: string) => Promise<void>
    respondUi: (paneId: string, response: PiRecord) => Promise<void>
    onEvent: (cb: (envelope: PiEventEnvelope) => void) => () => void
  }
  files: {
    listDir: (path: string) => Promise<DirEntry[]>
    readFile: (path: string, root?: string) => Promise<FileContent>
    writeFile: (path: string, content: string, root?: string) => Promise<void>
  }
  terminal: {
    create: (id: string, cwd: string) => Promise<{ shell: string }>
    write: (id: string, data: string) => Promise<void>
    kill: (id: string) => Promise<void>
    onData: (cb: (payload: { id: string; data: string }) => void) => () => void
    onExit: (cb: (payload: { id: string; code: number | null }) => void) => () => void
  }
  settings: {
    get: () => Promise<AppSettings>
    update: (patch: Partial<AppSettings>) => Promise<AppSettings>
  }
  sessionTools: {
    /** 保存或删除单个会话的工具配置；返回最新的全部会话配置 */
    set: (request: SessionToolSetRequest) => Promise<Record<string, SessionToolProfile>>
  }
  capabilities: {
    /** 重新扫描技能、插件与 MCP（项目级配置按 projectPath 展开） */
    list: (projectPath?: string) => Promise<CapabilitySnapshot>
    /** 切换单个技能 / 插件 / MCP 服务；返回扫描后的最新快照 */
    setEnabled: (target: CapabilityTarget, projectPath?: string) => Promise<CapabilitySnapshot>
    /** 切换单个内置工具（写入 Pi Studio 设置，启动 pi 时转成 --tools）；返回最新快照 */
    setTool: (name: string, enabled: boolean, projectPath?: string) => Promise<CapabilitySnapshot>
    /** 删除技能目录 / 插件文件（目录）或将 MCP 服务从配置中移除；返回最新快照 */
    delete: (target: CapabilityDeleteTarget, projectPath?: string) => Promise<CapabilitySnapshot>
  }
  context: {
    /** 列出 SYSTEM.md / APPEND_SYSTEM.md / AGENTS.md 等上下文文档 */
    list: (projectPath?: string) => Promise<ContextDocsSnapshot>
    /** 保存上下文文档；只允许写入已知的用户级/项目级文档路径 */
    save: (request: ContextSaveRequest) => Promise<ContextDocsSnapshot>
  }
  models: {
    /** 新增或更新 provider（同时保存本地服务启动配置），返回最新 provider 列表 */
    saveProvider: (draft: ProviderDraft) => Promise<ProviderConfig[]>
    /** 移除 models.json 中的 provider 覆盖项，并清理本地服务配置 */
    deleteProvider: (id: string) => Promise<ProviderConfig[]>
    /** 在 provider 下新增或更新模型 */
    saveModel: (providerId: string, draft: ModelDraft) => Promise<ProviderConfig[]>
    /** 删除 provider 下的某个模型 */
    deleteModel: (providerId: string, modelId: string) => Promise<ProviderConfig[]>
    /** 测试 endpoint 连通性，并读取可用模型 ID */
    probe: (providerId: string) => Promise<ProviderProbe>
    /**
     * 逐个思考等级向该模型发一次极小请求，看端点接不接受。
     * 结果可直接写进模型的 thinkingLevelMap，让等级菜单只列出真正可用的档位。
     */
    probeThinkingLevels: (providerId: string, modelId: string) => Promise<ThinkingProbeReport>
    /** 查询本地服务运行与健康状态 */
    localStatus: (providerId: string) => Promise<LocalServiceStatus>
    /** 执行本地服务的启动脚本并等待就绪 */
    startLocal: (providerId: string) => Promise<LocalServiceStatus>
    /** 停止本地服务（先执行停止脚本，再结束进程树） */
    stopLocal: (providerId: string) => Promise<LocalServiceStatus>
    /** 选择启动脚本文件 */
    pickScript: () => Promise<string | null>
    /** 本地服务状态变化（自动拉起、健康检查失败等） */
    onLocalStatus: (cb: (status: LocalServiceStatus) => void) => () => void
  }
  prompt: {
    /** 用当前模型把输入框草稿改写为更具体、可执行的提示词 */
    enhance: (request: EnhancePromptRequest) => Promise<EnhancePromptResult>
  }
  remote: {
    status: () => Promise<RemoteStatus>
    update: (patch: Partial<RemoteConfig>) => Promise<RemoteStatus>
    start: () => Promise<RemoteStatus>
    stop: () => Promise<RemoteStatus>
    rotateCode: () => Promise<RemoteStatus>
    revoke: (deviceId: string) => Promise<RemoteStatus>
    revokeAll: () => Promise<RemoteStatus>
    downloadCloudflared: () => Promise<{ ok: boolean; error?: string; source?: string }>
    pickCloudflared: () => Promise<string>
    downloadNgrok: () => Promise<{ ok: boolean; error?: string; source?: string }>
    pickNgrok: () => Promise<string>
    /** 樱花面板：账号信息、隧道列表、签到状态 */
    sakuraStatus: (refresh?: boolean) => Promise<SakuraPanel>
    sakuraTunnels: () => Promise<SakuraTunnel[]>
    downloadFrpc: () => Promise<{ ok: boolean; error?: string; version?: string }>
    pickFrpc: () => Promise<string>
    /** 手机端安装包与桌面端解耦：看当前提供的是哪份、能不能单独更新（不用重装桌面端） */
    apkStatus: () => Promise<RemoteApkStatus>
    apkCheck: () => Promise<RemoteApkStatus>
    apkDownload: () => Promise<{ ok: boolean; error?: string; version?: string }>
    apkReset: () => Promise<RemoteApkStatus>
    openSakuraLogin: () => Promise<void>
    sakuraCheckin: () => Promise<SakuraPanel>
    onStatus: (cb: (status: RemoteStatus) => void) => () => void
    onSakura: (cb: (panel: SakuraPanel) => void) => () => void
    onDownload: (cb: (state: RemoteDownloadState) => void) => () => void
    /** 手机端改了设置（主题、发送键等）时，把最新的整份设置推给桌面渲染层，立即生效 */
    onSettings: (cb: (settings: AppSettings) => void) => () => void
    /** 手机端请求打开会话/新建对话时，由渲染进程执行并回传结果 */
    onAction: (handler: (action: RemoteUiAction) => Promise<Omit<RemoteUiResult, 'id'>>) => () => void
  }
  dialogs: {
    onExtensionUi: (cb: (payload: { paneId: string; request: ExtensionUiRequest }) => void) => () => void
  }
}

declare global {
  interface Window {
    piStudio: WindowApi
  }
}
