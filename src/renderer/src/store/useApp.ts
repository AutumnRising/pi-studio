import { create } from 'zustand'
import type {
  AppSettings,
  AppSettings as Settings,
  BootstrapData,
  BuiltinToolInfo,
  CapabilityDeleteTarget,
  CapabilityTarget,
  ExtensionUiRequest,
  McpServerInfo,
  ModelInfo,
  PiInfo,
  PluginInfo,
  Project,
  ProviderConfig,
  SessionSummary,
  SessionToolProfile,
  SkillInfo,
  UsageReport
} from '@shared/types'
import type { AppRoute, ChatMessage, DraftImage, Pane, PaneLayout, PendingUi, SessionStats, ToolState } from '../lib/view-types'
import { extractText, extractThinking, extractToolCalls, nextPaneColor, pathKey, truncate, uid } from '../lib/utils'
import { imageBlocksOf } from '../lib/images'
import { isLocalEndpoint } from '../lib/endpoint'

interface FileViewerState {
  path: string
  root: string
  content: string
  original: string
  binary: boolean
  truncated: boolean
  loading: boolean
  saving: boolean
}

interface Toast {
  id: string
  kind: 'info' | 'success' | 'warning' | 'error'
  text: string
}

interface AppState {
  booted: boolean
  bootError?: string
  route: AppRoute
  settings: AppSettings
  bootstrap?: BootstrapData
  projects: Project[]
  sessions: SessionSummary[]
  usage?: UsageReport
  piInfo?: PiInfo
  providers: ProviderConfig[]
  skills: SkillInfo[]
  plugins: PluginInfo[]
  mcp: McpServerInfo[]
  tools: BuiltinToolInfo[]
  activeProjectId?: string
  panes: Pane[]
  activePaneId?: string
  layout: PaneLayout
  rightPanelOpen: boolean
  rightTab: 'context' | 'files' | 'tools'
  bottomOpen: boolean
  bottomTab: 'terminal' | 'output'
  sidebarCollapsed: boolean
  commandOpen: boolean
  shortcutsOpen: boolean
  fileViewer?: FileViewerState
  toasts: Toast[]
  agentHubOpen: boolean

  init: () => Promise<void>
  navigate: (route: AppRoute) => void
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  toggleTheme: () => Promise<void>
  toast: (kind: Toast['kind'], text: string) => void
  dismissToast: (id: string) => void

  refreshAll: () => Promise<void>
  /** 模型配置页保存后直接用新快照更新 Provider 列表 */
  applyProviders: (providers: ProviderConfig[]) => void
  refreshSessions: () => Promise<void>
  refreshCapabilities: () => Promise<void>
  setCapabilityEnabled: (target: CapabilityTarget) => Promise<void>
  setToolEnabled: (name: string, enabled: boolean) => Promise<void>
  /** 会话级工具：enabled=false 删除该会话配置，回落到全局默认 */
  setSessionTools: (sessionFile: string, enabled: boolean, tools?: string[]) => Promise<void>
  deleteCapability: (target: CapabilityDeleteTarget) => Promise<void>
  setCapabilityGroup: (group: 'skills' | 'plugins' | 'mcp', enabled: boolean) => Promise<void>
  openProject: (project: Project) => Promise<void>
  addProject: () => Promise<void>
  /** 把一个已知的磁盘路径直接登记成项目（手机端绑定时用，不弹选择框） */
  adoptProject: (path: string) => Promise<Project>
  /** 重命名项目：只改 Pi Studio 的显示名，不动文件夹 */
  renameProject: (id: string, name: string) => Promise<void>
  archiveProject: (id: string, archived?: boolean) => Promise<void>
  deleteProject: (id: string) => Promise<void>
  /** 重命名会话：写入会话文件，打开中的会话交给 pi 追加 */
  renameSession: (session: SessionSummary, name: string) => Promise<void>
  deleteSession: (session: SessionSummary) => Promise<void>
  /** 删除某个工作区（会话文件夹）下的全部会话记录 */
  deleteWorkspace: (cwd: string, name?: string) => Promise<void>
  setActiveProject: (id: string) => Promise<void>

  newChat: (projectPath?: string, options?: { sessionFile?: string; title?: string }) => Promise<string | null>
  /** 打开历史会话，返回 paneId；pi 启动失败时 pane 会带 error 状态 */
  selectSession: (session: SessionSummary) => Promise<string | null>
  /** 时间回溯：从这条消息分叉出新会话并打开（用户消息回溯到提问之前） */
  timeTravel: (paneId: string, message: ChatMessage) => Promise<void>
  setActivePane: (id: string) => void
  closePane: (id: string) => Promise<void>
  setLayout: (layout: PaneLayout) => void
  setDraft: (paneId: string, draft: string) => void
  /** 设置输入框里待发送的图片（添加/删掉缩略图都走这里，只有一个入口好追） */
  setDraftImages: (paneId: string, images: DraftImage[]) => void
  sendPrompt: (paneId: string, text: string) => Promise<void>
  /** 停掉当前这一轮（含正在跑的命令），再把这句作为新一轮发给模型 */
  interruptAndSend: (paneId: string, text: string) => Promise<void>
  cancelQueueItem: (paneId: string, kind: 'steering' | 'followUp', index: number) => Promise<void>
  stopPane: (paneId: string) => Promise<void>
  setPaneModel: (paneId: string, modelKey: string, options?: { quiet?: boolean }) => Promise<void>
  setPaneThinking: (paneId: string, level: string) => Promise<void>
  compactPane: (paneId: string) => Promise<void>
  reloadPane: (paneId: string) => Promise<void>
  respondUi: (paneId: string, response: Record<string, unknown>) => Promise<void>

  toggleRightPanel: (open?: boolean, tab?: AppState['rightTab']) => void
  toggleBottomPanel: (open?: boolean) => void
  setBottomTab: (tab: AppState['bottomTab']) => void
  toggleSidebar: () => void
  setCommandOpen: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  setAgentHubOpen: (open: boolean) => void

  openFile: (path: string, root: string) => Promise<void>
  closeFile: () => void
  setFileContent: (content: string) => void
  saveFile: () => Promise<void>

  handlePiEvent: (paneId: string, event: Record<string, any>) => void
  handleExtensionUi: (paneId: string, request: ExtensionUiRequest) => void
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  density: 'comfortable',
  piCommand: 'pi',
  sendKey: 'enter',
  showThinking: true,
  expandTools: false,
  sidebarCollapsed: false,
  rightPanelOpen: true,
  enableSkills: true,
  enablePlugins: true,
  enableMcp: true,
  closeToTray: false,
  toolOverrides: {},
  localServices: {},
  sessionTools: {},
  remote: {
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
}

function applyTheme(theme: AppSettings['theme']): void {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.documentElement.dataset.density = 'comfortable'
}

function makePane(project: Project, index: number, title?: string, sessionFile?: string, sessionId?: string): Pane {
  return {
    id: uid('pane'),
    projectId: project.id,
    projectPath: project.path,
    projectName: project.name,
    sessionFile,
    sessionId,
    title: title || '新对话',
    color: nextPaneColor(index),
    status: 'starting',
    messages: [],
    tools: {},
    live: null,
    streaming: false,
    models: [],
    thinkingLevels: ['off'],
    draft: '',
    pendingImages: [],
    queue: { steering: [], followUp: [] },
    startedAt: Date.now(),
    activityAt: Date.now(),
    autoScroll: true
  }
}

function normalizeMessages(raw: any[]): { messages: ChatMessage[]; tools: Record<string, ToolState> } {
  const messages: ChatMessage[] = []
  const tools: Record<string, ToolState> = {}
  for (const msg of raw) {
    if (!msg || typeof msg !== 'object') continue
    if (msg.role === 'system') continue
    if (msg.role === 'user') {
      const text = extractText(msg.content)
      const images = imageBlocksOf(msg.content)
      if (!text.trim() && images.length === 0) continue
      messages.push({
        id: uid('u'),
        role: 'user',
        text,
        images: images.length ? images : undefined,
        timestamp: Number(msg.timestamp) || Date.now()
      })
      continue
    }
    if (msg.role === 'assistant') {
      const text = extractText(msg.content)
      const thinking = extractThinking(msg.content)
      const toolCalls = extractToolCalls(msg.content)
      const images = imageBlocksOf(msg.content)
      if (!text.trim() && !thinking.trim() && toolCalls.length === 0 && images.length === 0) continue
      messages.push({
        id: uid('a'),
        role: 'assistant',
        text,
        thinking: thinking || undefined,
        toolCalls: toolCalls.length ? toolCalls : undefined,
        images: images.length ? images : undefined,
        timestamp: Number(msg.timestamp) || Date.now(),
        model: msg.model,
        provider: msg.provider,
        usage: msg.usage
          ? {
              input: msg.usage.input ?? 0,
              output: msg.usage.output ?? 0,
              reasoning: msg.usage.reasoning ?? 0,
              cacheRead: msg.usage.cacheRead ?? 0,
              cacheWrite: msg.usage.cacheWrite ?? 0,
              totalTokens: msg.usage.totalTokens ?? 0,
              cost: msg.usage.cost?.total ?? 0
            }
          : undefined,
        error: msg.errorMessage
      })
      for (const call of toolCalls) {
        if (!tools[call.id]) {
          tools[call.id] = {
            id: call.id,
            name: call.name,
            args: call.args,
            status: 'done',
            output: '',
            isError: false,
            startedAt: Number(msg.timestamp) || Date.now()
          }
        }
      }
      continue
    }
    if (msg.role === 'toolResult') {
      const output = extractText(msg.content)
      const images = imageBlocksOf(msg.content)
      tools[msg.toolCallId] = {
        id: msg.toolCallId,
        name: msg.toolName,
        args: tools[msg.toolCallId]?.args ?? {},
        status: msg.isError ? 'error' : 'done',
        output,
        images: images.length ? images : undefined,
        details: msg.details,
        isError: Boolean(msg.isError),
        startedAt: tools[msg.toolCallId]?.startedAt ?? Date.now()
      }
      continue
    }
    if (msg.role === 'bashExecution') {
      const id = uid('bash')
      messages.push({
        id,
        role: 'note',
        text: msg.output ?? '',
        timestamp: Number(msg.timestamp) || Date.now(),
        noteKind: 'bash',
        toolCalls: undefined
      })
      tools[id] = {
        id,
        name: 'bash',
        args: { command: msg.command },
        status: msg.exitCode === 0 || msg.exitCode === undefined ? 'done' : 'error',
        output: msg.output ?? '',
        isError: Boolean(msg.exitCode),
        startedAt: Number(msg.timestamp) || Date.now()
      }
      continue
    }
    if (msg.role === 'compactionSummary' || msg.role === 'branchSummary') {
      messages.push({
        id: uid('sum'),
        role: 'note',
        text: msg.summary ?? '',
        timestamp: Number(msg.timestamp) || Date.now(),
        noteKind: msg.role === 'compactionSummary' ? 'compaction' : 'branch'
      })
    }
  }
  return { messages, tools }
}

function statsFrom(data: any): SessionStats | undefined {
  if (!data) return undefined
  return {
    tokens: {
      input: data.tokens?.input ?? 0,
      output: data.tokens?.output ?? 0,
      cacheRead: data.tokens?.cacheRead ?? 0,
      cacheWrite: data.tokens?.cacheWrite ?? 0,
      total: data.tokens?.total ?? 0
    },
    cost: data.cost ?? 0,
    contextUsage: data.contextUsage,
    userMessages: data.userMessages ?? 0,
    assistantMessages: data.assistantMessages ?? 0,
    toolCalls: data.toolCalls ?? 0,
    totalMessages: data.totalMessages ?? 0
  }
}

/**
 * 用流式事件里的 usage 即时估算上下文占用。
 * 口径与 pi 的 calculateContextTokens 一致：优先 totalTokens，否则 input + output + cacheRead + cacheWrite。
 */
function liveContextStats(pane: Pane, usage: unknown): SessionStats | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const u = usage as Record<string, unknown>
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const tokens = num(u.totalTokens) || num(u.input) + num(u.output) + num(u.cacheRead) + num(u.cacheWrite)
  if (tokens <= 0) return undefined
  const contextWindow = pane.model?.contextWindow || pane.stats?.contextUsage?.contextWindow || 0
  if (contextWindow <= 0) return undefined
  const base: SessionStats = pane.stats ?? {
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    totalMessages: 0
  }
  return {
    ...base,
    contextUsage: {
      tokens,
      contextWindow,
      percent: (tokens / contextWindow) * 100
    }
  }
}

export const useApp = create<AppState>((set, get) => ({
  booted: false,
  route: 'workbench',
  settings: DEFAULT_SETTINGS,
  projects: [],
  sessions: [],
  providers: [],
  skills: [],
  plugins: [],
  mcp: [],
  tools: [],
  panes: [],
  layout: 'single',
  rightPanelOpen: true,
  rightTab: 'context',
  bottomOpen: false,
  bottomTab: 'terminal',
  sidebarCollapsed: false,
  commandOpen: false,
  shortcutsOpen: false,
  toasts: [],
  agentHubOpen: false,

  init: async () => {
    try {
      const data = await window.piStudio.app.bootstrap()
      applyTheme(data.settings.theme)
      set({
        booted: true,
        bootstrap: data,
        settings: data.settings,
        projects: data.projects,
        sessions: data.sessions,
        usage: data.usage,
        piInfo: data.pi,
        providers: data.providers,
        skills: data.skills,
        plugins: data.plugins,
        mcp: data.mcp,
        tools: data.tools,
        activeProjectId: data.projects.filter((p) => !p.archived).slice().sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0]?.id,
        sidebarCollapsed: data.settings.sidebarCollapsed,
        rightPanelOpen: data.settings.rightPanelOpen
      })
      if (data.settings.theme === 'system') {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme('system'))
      }
      // 手机端改了设置（主题、发送键等）：桌面层立刻跟上，不用重启
      window.piStudio.remote.onSettings((next) => {
        applyTheme(next.theme)
        set({ settings: next })
      })
    } catch (error) {
      set({ booted: true, bootError: error instanceof Error ? error.message : String(error) })
    }
  },

  navigate: (route) => set({ route }),

  updateSettings: async (patch) => {
    const next = { ...get().settings, ...patch }
    set({ settings: next })
    if (patch.theme) applyTheme(patch.theme)
    try {
      const saved = await window.piStudio.settings.update(patch)
      set({ settings: saved })
    } catch (error) {
      get().toast('error', `设置保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  toggleTheme: async () => {
    const current = get().settings.theme
    const next = current === 'dark' ? 'light' : 'dark'
    await get().updateSettings({ theme: next })
  },

  toast: (kind, text) => {
    const id = uid('toast')
    set((state) => ({ toasts: [...state.toasts, { id, kind, text }] }))
    setTimeout(() => get().dismissToast(id), 4200)
  },
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  refreshAll: async () => {
    try {
      const data = await window.piStudio.app.reloadBootstrap()
      set({
        bootstrap: data,
        projects: data.projects,
        sessions: data.sessions,
        usage: data.usage,
        piInfo: data.pi,
        providers: data.providers,
        skills: data.skills,
        plugins: data.plugins,
        mcp: data.mcp
      })
    } catch (error) {
      get().toast('error', `刷新失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  applyProviders: (providers) => set({ providers }),

  refreshSessions: async () => {    // 侧栏按项目分组展示所有会话，因此这里必须取全量；
    // 只取当前项目会导致其它项目永远显示“暂无会话”。
    const [sessions, usage] = await Promise.all([
      window.piStudio.sessions.list(),
      window.piStudio.sessions.usage(180)
    ])
    set({ sessions, usage })
  },

  refreshCapabilities: async () => {
    const state = get()
    const projectPath = state.projects.find((p) => p.id === state.activeProjectId)?.path
    try {
      const snapshot = await window.piStudio.capabilities.list(projectPath)
      set({ skills: snapshot.skills, plugins: snapshot.plugins, mcp: snapshot.mcp, tools: snapshot.tools })
    } catch (error) {
      get().toast('error', `能力扫描失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  setCapabilityEnabled: async (target) => {
    // 先乐观更新开关，失败时用主进程扫描结果回滚
    set((state) => ({
      skills:
        target.kind === 'skill'
          ? state.skills.map((item) => (item.dir === target.id ? { ...item, enabled: target.enabled } : item))
          : state.skills,
      plugins:
        target.kind === 'plugin'
          ? state.plugins.map((item) => (item.path === target.id ? { ...item, enabled: target.enabled } : item))
          : state.plugins,
      mcp:
        target.kind === 'mcp'
          ? state.mcp.map((item) => (item.name === target.id ? { ...item, enabled: target.enabled } : item))
          : state.mcp
    }))
    const state = get()
    const projectPath = state.projects.find((p) => p.id === state.activeProjectId)?.path
    const label = target.kind === 'skill' ? '技能' : target.kind === 'plugin' ? '插件' : 'MCP 服务'
    try {
      const snapshot = await window.piStudio.capabilities.setEnabled(target, projectPath)
      set({ skills: snapshot.skills, plugins: snapshot.plugins, mcp: snapshot.mcp, tools: snapshot.tools })
      get().toast('success', `${label}已${target.enabled ? '启用' : '停用'}（新建对话生效）`)
    } catch (error) {
      await get().refreshCapabilities()
      get().toast('error', `切换${label}失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  setToolEnabled: async (name, enabled) => {
    // 工具开关存在 Pi Studio 设置里，先乐观更新，失败时重新扫描回滚
    set((state) => ({
      tools: state.tools.map((tool) => (tool.name === name ? { ...tool, enabled } : tool))
    }))
    const state = get()
    const projectPath = state.projects.find((p) => p.id === state.activeProjectId)?.path
    try {
      const snapshot = await window.piStudio.capabilities.setTool(name, enabled, projectPath)
      const settings = await window.piStudio.settings.get()
      set({ skills: snapshot.skills, plugins: snapshot.plugins, mcp: snapshot.mcp, tools: snapshot.tools, settings })
      get().toast('success', `${name} 已${enabled ? '启用' : '停用'}（新建对话生效）`)
    } catch (error) {
      await get().refreshCapabilities()
      get().toast('error', `切换工具失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  setSessionTools: async (sessionFile, enabled, tools = []) => {
    // 先乐观更新面板，再用主进程写回的结果（含 updatedAt）覆盖
    const key = pathKey(sessionFile)
    const previous = get().settings.sessionTools ?? {}
    const optimistic = { ...previous }
    if (enabled) optimistic[key] = { enabled: true, tools: [...new Set(tools)].sort(), updatedAt: Date.now() }
    else delete optimistic[key]
    set((state) => ({ settings: { ...state.settings, sessionTools: optimistic } }))
    // 主进程是读改写，连续点开关时必须串行，否则后一次会覆盖前一次的工具集合；
    // 先吞掉上一次的失败，避免一次错误让后续保存全部被跳过。
    sessionToolsQueue = sessionToolsQueue
      .catch(() => ({}))
      .then(() => window.piStudio.sessionTools.set({ sessionFile, enabled, tools }))
    try {
      const saved = await sessionToolsQueue
      set((state) => ({ settings: { ...state.settings, sessionTools: saved } }))
    } catch (error) {
      set((state) => ({ settings: { ...state.settings, sessionTools: previous } }))
      get().toast('error', `保存会话工具失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  deleteCapability: async (target) => {
    const state = get()
    const projectPath = state.projects.find((p) => p.id === state.activeProjectId)?.path
    const label = target.kind === 'skill' ? '技能' : target.kind === 'plugin' ? '插件' : 'MCP 服务'
    try {
      const snapshot = await window.piStudio.capabilities.delete(target, projectPath)
      set({ skills: snapshot.skills, plugins: snapshot.plugins, mcp: snapshot.mcp, tools: snapshot.tools })
      get().toast(
        'success',
        `已删除${label}${target.name ? ` ${target.name}` : ''}（新建对话生效）`
      )
    } catch (error) {
      get().toast('error', `删除${label}失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  setCapabilityGroup: async (group, enabled) => {
    const key = group === 'skills' ? 'enableSkills' : group === 'plugins' ? 'enablePlugins' : 'enableMcp'
    await get().updateSettings({ [key]: enabled })
    const label = group === 'skills' ? '技能' : group === 'plugins' ? '插件' : 'MCP'
    get().toast('info', `${label}总开关已${enabled ? '打开' : '关闭'}，子项开关保持原状态（新建对话生效）`)
  },

  openProject: async (project) => {
    set({ activeProjectId: project.id, route: 'workbench' })
    await window.piStudio.projects.touch(project.id)
    await get().refreshSessions()
    void get().refreshCapabilities()
  },

  addProject: async () => {
    const path = await window.piStudio.app.pickFolder()
    if (!path) return
    const project = await window.piStudio.projects.add(path)
    set((state) => ({
      projects: [project, ...state.projects.filter((p) => p.id !== project.id)],
      activeProjectId: project.id,
      route: 'workbench'
    }))
    await get().refreshSessions()
    get().toast('success', `已添加项目 ${project.name}`)
    void get().refreshCapabilities()
  },

  adoptProject: async (path) => {
    const project = await window.piStudio.projects.add(path)
    set((state) => ({
      projects: [project, ...state.projects.filter((p) => p.id !== project.id)]
    }))
    void get().refreshCapabilities()
    return project
  },

  renameProject: async (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      const projects = await window.piStudio.projects.rename(id, trimmed)
      // 标签页与面包屑用的是 pane 上的快照，一并更新
      set((state) => ({
        projects,
        panes: state.panes.map((pane) => (pane.projectId === id ? { ...pane, projectName: trimmed } : pane))
      }))
      get().toast('success', `项目已重命名为「${trimmed}」`)
    } catch (error) {
      get().toast('error', `重命名项目失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  archiveProject: async (id, archived = true) => {
    const projects = await window.piStudio.projects.archive(id, archived)
    const fallback = projects.filter((p) => !p.archived)[0]
    const project = projects.find((p) => p.id === id)
    set((state) => ({
      projects,
      activeProjectId: state.activeProjectId === id && archived ? fallback?.id : state.activeProjectId
    }))
    if (archived) void get().refreshCapabilities()
    get().toast('success', archived ? `已归档项目 ${project?.name ?? ''}` : `已恢复项目 ${project?.name ?? ''}`)
  },

  deleteProject: async (id) => {
    const state = get()
    const project = state.projects.find((p) => p.id === id)
    // 先停掉该项目下所有 pi 会话，避免删除时文件仍被占用
    for (const pane of state.panes.filter((p) => p.projectId === id)) {
      await get().closePane(pane.id)
    }
    try {
      const result = await window.piStudio.projects.delete(id)
      set((s) => ({
        projects: result.projects,
        sessions: result.sessions,
        activeProjectId:
          s.activeProjectId === id
            ? result.projects.filter((p) => !p.archived)[0]?.id
            : s.activeProjectId
      }))
      void get().refreshCapabilities()
      get().toast(
        'success',
        `已删除项目 ${project?.name ?? ''}：${result.trashedSessions} 个会话移入回收站，项目文件夹未删除`
      )
    } catch (error) {
      get().toast('error', `删除项目失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  renameSession: async (session, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const pane = get().panes.find((p) => p.sessionFile === session.file)
    try {
      const sessions = await window.piStudio.sessions.rename({
        sessionFile: session.file,
        name: trimmed,
        paneId: pane?.id
      })
      set((state) => ({
        sessions,
        panes: state.panes.map((item) => (item.sessionFile === session.file ? { ...item, title: trimmed } : item))
      }))
      get().toast('success', `会话已重命名为「${trimmed}」`)
    } catch (error) {
      get().toast('error', `重命名会话失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  deleteSession: async (session) => {
    const state = get()
    const pane = state.panes.find((p) => p.sessionFile === session.file)
    if (pane) await get().closePane(pane.id)
    try {
      const sessions = await window.piStudio.sessions.delete(session.file)
      set({ sessions })
      get().toast('success', `已删除会话「${session.title}」`)
    } catch (error) {
      get().toast('error', `删除会话失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  deleteWorkspace: async (cwd, name) => {
    const state = get()
    // 先关掉该工作区下打开的对话，避免删除后仍持有会话文件
    for (const pane of state.panes.filter((p) => pathKey(p.projectPath) === pathKey(cwd))) {
      await get().closePane(pane.id)
    }
    try {
      const result = await window.piStudio.sessions.deleteWorkspace(cwd)
      set({ sessions: result.sessions })
      get().toast(
        result.trashed > 0 ? 'success' : 'info',
        result.trashed > 0
          ? `已删除「${name ?? cwd}」的 ${result.trashed} 个会话记录`
          : `「${name ?? cwd}」下没有可删除的会话记录`
      )
    } catch (error) {
      get().toast('error', `删除会话文件夹失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  setActiveProject: async (id) => {
    const project = get().projects.find((p) => p.id === id)
    if (!project) return
    set({ activeProjectId: id })
    await window.piStudio.projects.touch(id)
    await get().refreshSessions()
    void get().refreshCapabilities()
  },

  newChat: async (projectPath, options) => {
    const state = get()
    let project = projectPath
      ? state.projects
          .slice()
          .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
          .find((p) => pathKey(p.path) === pathKey(projectPath))
      : state.projects.find((p) => p.id === state.activeProjectId)
    if (projectPath && !project) {
      // 显式指定的目录还不在项目列表里：登记后再开新对话
      try {
        project = await window.piStudio.projects.add(projectPath)
        set((s) => ({ projects: [project!, ...s.projects.filter((p) => p.id !== project!.id)] }))
      } catch {
        project = undefined
      }
    }
    project = project ?? state.projects.find((p) => !p.archived) ?? state.projects[0]
    if (!project) {
      get().toast('warning', '请先打开一个项目')
      await get().addProject()
      return null
    }
    const pane = makePane(project, state.panes.length, options?.title, options?.sessionFile)
    set((s) => ({
      panes: [...s.panes, pane],
      activePaneId: pane.id,
      activeProjectId: project!.id,
      route: 'workbench',
      layout: s.panes.length === 0 ? 'single' : s.layout
    }))
    await startPane(pane.id, options?.sessionFile)
    if (state.activeProjectId !== project.id) void get().refreshCapabilities()
    return pane.id
  },

  selectSession: async (session) => {
    const state = get()
    // 会话刚启动、JSONL 还没落盘时 sessionFile 可能为空，用 sessionId 兜底去重
    const existing = state.panes.find(
      (p) => p.sessionFile === session.file || (!!session.id && p.sessionId === session.id)
    )
    if (existing) {
      set({ activePaneId: existing.id, route: 'workbench' })
      return existing.id
    }
    let project = state.projects.find((p) => pathKey(p.path) === pathKey(session.cwd))
    if (!project) {
      project = await window.piStudio.projects.add(session.cwd)
      set((s) => ({ projects: [project!, ...s.projects] }))
    } else if (project.archived) {
      // 从历史里打开已归档项目的会话时自动恢复，避免项目在侧栏不可见
      const projects = await window.piStudio.projects.archive(project.id, false)
      project = projects.find((p) => p.id === project!.id) ?? project
      set({ projects })
    }
    const pane = makePane(project, state.panes.length, session.title, session.file, session.id)
    pane.status = 'starting'
    set((s) => ({
      panes: [...s.panes, pane],
      activePaneId: pane.id,
      activeProjectId: project!.id,
      route: 'workbench'
    }))
    if (state.activeProjectId !== project.id) void get().refreshCapabilities()
    await startPane(pane.id, session.file)
    return pane.id
  },

  setActivePane: (id) => set({ activePaneId: id }),

  timeTravel: async (paneId, message) => {
    const state = get()
    const pane = state.panes.find((p) => p.id === paneId)
    if (!pane?.sessionFile) {
      get().toast('warning', '这条消息还没有写入会话文件，暂时无法回溯')
      return
    }
    if (message.role !== 'user' && message.role !== 'assistant') return
    try {
      const result = await window.piStudio.sessions.fork({
        sessionFile: pane.sessionFile,
        role: message.role,
        timestamp: message.timestamp,
        text: message.text
      })
      const project = state.projects.find((p) => p.id === pane.projectId)
      if (!project) throw new Error('找不到会话所属项目')
      const next = makePane(project, state.panes.length, result.title, result.file, result.id)
      set((s) => ({
        panes: [...s.panes, next],
        activePaneId: next.id,
        activeProjectId: project.id,
        route: 'workbench'
      }))
      // 回溯到提问之前时，把原问题回填到新会话的输入框，改完即可重新发送
      if (result.prompt) get().setDraft(next.id, result.prompt)
      void startPane(next.id, result.file)
      void get().refreshSessions()
      get().toast(
        'success',
        message.role === 'user'
          ? `已回溯到这条提问之前（${result.title}），原问题已填回输入框`
          : `已创建回溯会话「${result.title}」`
      )
    } catch (error) {
      get().toast('error', `时间回溯失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  closePane: async (id) => {
    const state = get()
    const pane = state.panes.find((p) => p.id === id)
    const rest = state.panes.filter((p) => p.id !== id)
    set({
      panes: rest,
      activePaneId: state.activePaneId === id ? rest[rest.length - 1]?.id : state.activePaneId
    })
    if (pane) await window.piStudio.pi.stop(pane.id)
  },

  setLayout: (layout) => set({ layout }),

  setDraftImages: (paneId, images) =>
    set((state) => ({
      panes: state.panes.map((p) => (p.id === paneId ? { ...p, pendingImages: images } : p))
    })),

  setDraft: (paneId, draft) =>
    set((state) => ({
      panes: state.panes.map((p) => (p.id === paneId ? { ...p, draft } : p))
    })),

  sendPrompt: async (paneId, text) => {
    const pane = get().panes.find((p) => p.id === paneId)
    const pendingImages = pane?.pendingImages ?? []
    // 允许「只有图、没文字」的发送：粘一张截图直接问，是最常见的用法
    if (!pane || (!text.trim() && pendingImages.length === 0)) return
    const trimmed = text.trim()
    const imageDataUrls = pendingImages.map((image) => `data:${image.mimeType};base64,${image.data}`)
    // 带图时超时给宽一点：本地模型要先处理图片，30 秒不够（与手机端同口径）
    const promptTimeout = pendingImages.length ? 90_000 : 30_000
    const appended = !pane.streaming
    const localId = uid('local')
    set((state) => ({
      panes: state.panes.map((p) =>
        p.id === paneId
          ? {
              ...p,
              draft: '',
              status: p.streaming ? p.status : 'thinking',
              activityAt: Date.now(),
              messages: appended
                ? [
                    ...p.messages,
                    {
                      id: localId,
                      role: 'user' as const,
                      text: trimmed,
                      // 本地先把自己的图块画出来（ImageGrid 读 data URL），不用等回读会话文件
                      images: imageDataUrls.length ? imageDataUrls : undefined,
                      timestamp: Date.now()
                    }
                  ]
                : p.messages,
              // 只有图没有文字时不拿空串当标题
              title: p.title === '新对话' && trimmed ? truncate(trimmed, 44) : p.title,
              pendingImages: []
            }
          : p
      )
    }))
    try {
      const command: Record<string, unknown> = { type: 'prompt', message: trimmed }
      // 图片块直接交给 pi（与手机端同一形态：{type:'image', data, mimeType}）
      if (pendingImages.length) {
        command.images = pendingImages.map((image) => ({
          type: 'image',
          data: image.data,
          mimeType: image.mimeType
        }))
      }
      // pi 只在「自己确实在跑」时才看 streamingBehavior：空闲时忽略，忙时按 steer 排队。
      // 这里始终带上，避免渲染层 streaming 状态比 pi 慢半拍时被 "already processing" 拒掉，
      // 也不至于被重试逻辑降级成 followUp（那要等整轮跑完才投递）。
      command.streamingBehavior = 'steer'
      let response = await window.piStudio.pi.command(paneId, command, promptTimeout)
      // 渲染层的 streaming 可能和 pi 的真实状态错开（agent_end 与 agent_settled 之间、
      // 或者刚中止还在收尾），这时 pi 直接以 "Agent is already processing" 拒掉消息。
      // 这不是故障：补上 streamingBehavior 重发一次，让它排在当前回合之后。
      if (!response.success && /already processing/i.test(String(response.error ?? ''))) {
        response = await window.piStudio.pi.command(
          paneId,
          { ...command, streamingBehavior: 'followUp' },
          promptTimeout
        )
        if (response.success) get().toast('info', 'agent 仍在处理上一条消息，这条已排队')
      }
      if (!response.success) throw new Error(response.error || 'pi 拒绝了该消息')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      get().toast('error', `发送失败：${message}`)
      // 发送被拒不等于连接断了：不要把 pane 标成 error（那会显示「连接已中断」并挡住后续发送），
      // 把没发出去的内容放回输入框，避免用户重打。
      set((state) => ({
        panes: state.panes.map((p) =>
          p.id === paneId
            ? {
                ...p,
                messages: appended ? p.messages.filter((m) => m.id !== localId) : p.messages,
                draft: p.draft || trimmed,
                // 图片不能丢：重新粘一张截图比重新打一遍字麻烦得多
                pendingImages: p.pendingImages.length ? p.pendingImages : pendingImages,
                status: p.streaming ? p.status : 'idle',
                error: undefined
              }
            : p
        )
      }))
    }
  },

  // pi 的 steer 只保证「当前工具批次结束后、下一次 LLM 调用前」投递：
  // 一条卡住的命令（sleep、长构建、等输入）会让插话一直排在队列里，等于没送出去。
  // 想立刻交流只能停掉这一轮——abort 会中断工具与生成并等 pi 空闲，然后再把这句话
  // 作为新一轮 prompt 发出去（不能先 steer 再 abort：那样消息会留在上下文里没人回答）。
  interruptAndSend: async (paneId, text) => {
    const trimmed = text.trim()
    if (!trimmed) return
    try {
      await window.piStudio.pi.command(paneId, { type: 'abort' }, 15_000)
    } catch {
      // pi 可能刚好自己结束了这一轮，继续发即可
    }
    set((state) => ({ panes: state.panes.map((p) => (p.id === paneId ? { ...p, streaming: false, live: null } : p)) }))
    get().toast('info', '已停下当前这一轮，正在把你的消息发出去')
    await get().sendPrompt(paneId, trimmed)
  },

  // 撤回排队中的消息：pi 只提供「清空整条队列」，所以先 clear_queue 拿回权威快照，
  // 再把要保留的按原类型、原顺序重新入队，被撤回的那条放回输入框供修改后重发。
  cancelQueueItem: async (paneId, kind, index) => {
    const pane = get().panes.find((p) => p.id === paneId)
    if (!pane) return
    const target = pane.queue[kind][index]
    if (target === undefined) return
    const recallToDraft = (text: string): void => {
      set((state) => ({
        panes: state.panes.map((p) =>
          p.id === paneId
            ? { ...p, draft: p.draft.trim() ? `${p.draft.trim()}\n\n${text}` : text }
            : p
        )
      }))
    }
    try {
      const response = await window.piStudio.pi.command(paneId, { type: 'clear_queue' }, 15_000)
      if (!response.success) throw new Error(response.error || 'pi 拒绝了撤回')
      const data = (response.data ?? {}) as { steering?: unknown; followUp?: unknown }
      const steering = Array.isArray(data.steering) ? data.steering.map(String) : pane.queue.steering
      const followUp = Array.isArray(data.followUp) ? data.followUp.map(String) : pane.queue.followUp
      const own = kind === 'steering' ? [...steering] : [...followUp]
      const at = own.indexOf(target)
      // 不在快照里说明它在清空前已经被 agent 取走了，收不回来
      if (at === -1) {
        set((state) => ({
          panes: state.panes.map((p) => (p.id === paneId ? { ...p, queue: { steering, followUp } } : p))
        }))
        get().toast('info', '这条消息已经开始处理，无法撤回')
        return
      }
      own.splice(at, 1)
      const nextSteering = kind === 'steering' ? own : steering
      const nextFollowUp = kind === 'followUp' ? own : followUp
      // 先把要保留的放回队列（steer 中途插话、follow_up 排在本回合之后）
      const failed: string[] = []
      for (const message of nextSteering) {
        const r = await window.piStudio.pi.command(paneId, { type: 'steer', message }, 20_000)
        if (!r.success) failed.push(message)
      }
      for (const message of nextFollowUp) {
        const r = await window.piStudio.pi.command(paneId, { type: 'follow_up', message }, 20_000)
        if (!r.success) failed.push(message)
      }
      set((state) => ({
        panes: state.panes.map((p) => (p.id === paneId ? { ...p, queue: { steering: nextSteering, followUp: nextFollowUp } } : p))
      }))
      recallToDraft(target)
      if (failed.length > 0) {
        get().toast('error', `有 ${failed.length} 条排队消息没能重新入队，已放回输入框`)
        for (const message of failed) recallToDraft(message)
      } else {
        get().toast('success', '已撤回，内容放回输入框，可修改后重发')
      }
    } catch (error) {
      get().toast('error', `撤回失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  stopPane: async (paneId) => {
    try {
      await window.piStudio.pi.command(paneId, { type: 'abort' }, 10_000)
    } catch {
      // pi may be between turns
    }
    set((state) => ({
      panes: state.panes.map((p) =>
        p.id === paneId ? { ...p, status: 'idle', streaming: false, live: null, activityAt: Date.now() } : p
      )
    }))
  },

  setPaneModel: async (paneId, modelKey, options) => {
    const [provider, ...rest] = modelKey.split('/')
    const modelId = rest.join('/')
    try {
      const response = await window.piStudio.pi.command(paneId, { type: 'set_model', provider, modelId }, 20_000)
      if (!response.success) throw new Error(response.error || '切换模型失败')
      const model = response.data as ModelInfo
      set((state) => ({
        panes: state.panes.map((p) => (p.id === paneId ? { ...p, model: { ...model, key: modelKey } } : p))
      }))
      // 记住这次用的模型：下次新建对话直接沿用它（而不是回到 pi 的默认模型）
      if (get().settings.lastModel !== modelKey) void get().updateSettings({ lastModel: modelKey })
      if (!options?.quiet) get().toast('success', `已切换到 ${model.name || modelId}`)
    } catch (error) {
      get().toast('error', `切换模型失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  setPaneThinking: async (paneId, level) => {
    try {
      const response = await window.piStudio.pi.command(paneId, { type: 'set_thinking_level', level }, 15_000)
      if (!response.success) throw new Error(response.error || '切换思考等级失败')
      set((state) => ({
        panes: state.panes.map((p) => (p.id === paneId ? { ...p, thinkingLevel: level } : p))
      }))
      if (get().settings.lastThinking !== level) void get().updateSettings({ lastThinking: level })
    } catch (error) {
      get().toast('error', `切换思考等级失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  compactPane: async (paneId) => {
    get().toast('info', '正在压缩上下文…')
    try {
      const response = await window.piStudio.pi.command(paneId, { type: 'compact' }, 180_000)
      if (!response.success) throw new Error(response.error || '压缩失败')
      get().toast('success', '上下文压缩完成')
      void refreshPaneStats(paneId)
    } catch (error) {
      get().toast('error', `压缩失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  reloadPane: async (paneId) => {
    const pane = get().panes.find((p) => p.id === paneId)
    if (!pane) return
    get().toast('info', '正在重新加载对话…')
    set((state) => ({
      panes: state.panes.map((p) =>
        p.id === paneId
          ? {
              ...p,
              status: 'starting',
              streaming: false,
              live: null,
              error: undefined,
              queue: { steering: [], followUp: [] }
            }
          : p
      )
    }))
    try {
      await window.piStudio.pi.stop(paneId)
    } catch {
      // 进程可能已经退出，忽略即可
    }
    await startPane(paneId, pane.sessionFile)
    void get().refreshCapabilities()
    const next = get().panes.find((p) => p.id === paneId)
    if (next && next.status !== 'error') get().toast('success', '已重新加载对话与技能配置')
  },

  respondUi: async (paneId, response) => {
    await window.piStudio.pi.respondUi(paneId, response)
    set((state) => ({
      panes: state.panes.map((p) => (p.id === paneId ? { ...p, pendingUi: undefined } : p))
    }))
  },

  toggleRightPanel: (open, tab) => {
    const state = get()
    const next = open ?? !state.rightPanelOpen
    set({ rightPanelOpen: next, rightTab: tab ?? state.rightTab })
    void get().updateSettings({ rightPanelOpen: next })
  },
  toggleBottomPanel: (open) => set((state) => ({ bottomOpen: open ?? !state.bottomOpen })),
  setBottomTab: (tab) => set({ bottomTab: tab, bottomOpen: true }),
  toggleSidebar: () => {
    const next = !get().sidebarCollapsed
    set({ sidebarCollapsed: next })
    void get().updateSettings({ sidebarCollapsed: next })
  },
  setCommandOpen: (open) => set({ commandOpen: open }),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  setAgentHubOpen: (open) => set({ agentHubOpen: open }),

  openFile: async (path, root) => {
    set({
      fileViewer: { path, root, content: '', original: '', binary: false, truncated: false, loading: true, saving: false }
    })
    try {
      const file = await window.piStudio.files.readFile(path, root)
      set({
        fileViewer: {
          path,
          root,
          content: file.content,
          original: file.content,
          binary: file.binary,
          truncated: file.truncated,
          loading: false,
          saving: false
        }
      })
    } catch (error) {
      get().toast('error', `无法打开文件：${error instanceof Error ? error.message : String(error)}`)
      set({ fileViewer: undefined })
    }
  },
  closeFile: () => set({ fileViewer: undefined }),
  setFileContent: (content) =>
    set((state) => (state.fileViewer ? { fileViewer: { ...state.fileViewer, content } } : {})),
  saveFile: async () => {
    const viewer = get().fileViewer
    if (!viewer) return
    set({ fileViewer: { ...viewer, saving: true } })
    try {
      await window.piStudio.files.writeFile(viewer.path, viewer.content, viewer.root)
      set({ fileViewer: { ...viewer, original: viewer.content, saving: false } })
      get().toast('success', '文件已保存')
    } catch (error) {
      set({ fileViewer: { ...viewer, saving: false } })
      get().toast('error', `保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  handlePiEvent: (paneId, event) => {
    const patchPane = (fn: (pane: Pane) => Pane): void =>
      set((state) => ({ panes: state.panes.map((p) => (p.id === paneId ? fn(p) : p)) }))

    switch (event.type) {
      case 'message_start': {
        if (event.message?.role === 'assistant') {
          // 新一轮开始：预填充计时从这里起；上一轮的 firstAt/速率作废
          speedsStartAt.set(paneId, Date.now())
          speedsFirstAt.delete(paneId)
          patchPane((p) => ({ ...p, live: { text: '', thinking: '', toolCalls: [] }, streaming: true, status: 'thinking', activityAt: Date.now() }))
        }
        break
      }
      case 'message_update': {
        const update = event.assistantMessageEvent
        if (!update) break
        const now = Date.now()
        // 首个 delta 到达：解码计时从这里起（每轮只记一次）
        if ((update.type === 'text_delta' || update.type === 'thinking_delta') && !speedsFirstAt.has(paneId)) {
          speedsFirstAt.set(paneId, now)
        }
        patchPane((p) => {
          // 上下文占用跟着流式 usage 走（约 400ms 一次），不必等整轮结束
          let next = p
          if (event.usage && now - (liveContextAt.get(paneId) ?? 0) >= 400) {
            const stats = liveContextStats(p, event.usage)
            if (stats) {
              liveContextAt.set(paneId, now)
              next = { ...next, stats }
            }
          }
          const live = next.live ?? { text: '', thinking: '', toolCalls: [] }
          if (update.type === 'text_delta') return { ...next, live: { ...live, text: live.text + (update.delta ?? '') }, status: 'streaming', activityAt: now }
          if (update.type === 'thinking_delta') return { ...next, live: { ...live, thinking: live.thinking + (update.delta ?? '') }, status: 'thinking', activityAt: now }
          if (update.type === 'toolcall_end' && update.toolCall) {
            const call = update.toolCall
            const toolCalls = live.toolCalls.some((c) => c.id === call.id)
              ? live.toolCalls
              : [...live.toolCalls, { id: call.id, name: call.name, args: call.arguments ?? {} }]
            return { ...next, live: { ...live, toolCalls }, activityAt: now }
          }
          return next
        })
        break
      }
      case 'message_end': {
        const msg = event.message
        if (!msg) break
        if (msg.role === 'user') {
          const text = extractText(msg.content)
          const images = imageBlocksOf(msg.content)
          if (!text.trim() && images.length === 0) break
          patchPane((p) => {
            const last = p.messages[p.messages.length - 1]
            if (last?.role === 'user' && last.text.trim() === text.trim()) {
              return {
                ...p,
                messages: [
                  ...p.messages.slice(0, -1),
                  { ...last, text, images: images.length ? images : last.images, timestamp: Number(msg.timestamp) || last.timestamp }
                ]
              }
            }
            return {
              ...p,
              messages: [
                ...p.messages,
                { id: uid('u'), role: 'user', text, images: images.length ? images : undefined, timestamp: Number(msg.timestamp) || Date.now() }
              ]
            }
          })
        } else if (msg.role === 'assistant') {
          const text = extractText(msg.content)
          const thinking = extractThinking(msg.content)
          const toolCalls = extractToolCalls(msg.content)
          const images = imageBlocksOf(msg.content)
          const usage = msg.usage
          // 解码/预填充速率：解码 = usage.output /（首 delta → 本条结束），预填充 = usage.input /（首 delta - message_start）。
          // 与主进程 remote/index.ts 的 speedsOf 同口径；生成中 decode 一直是 0，这里才算出本轮最终值。
          const now = Date.now()
          const startAt = speedsStartAt.get(paneId) ?? 0
          const firstAt = speedsFirstAt.get(paneId) ?? 0
          const outputTokens = Number(usage?.output ?? 0)
          const inputTokens = Number(usage?.input ?? 0)
          const decodeSec = firstAt > 0 ? (now - firstAt) / 1000 : 0
          const prefillSec = firstAt > 0 && startAt > 0 ? (firstAt - startAt) / 1000 : 0
          const speeds = {
            decode: decodeSec > 0.2 && outputTokens > 0 ? Math.round((outputTokens / decodeSec) * 10) / 10 : 0,
            prefill: prefillSec > 0.05 && inputTokens > 0 ? Math.round(inputTokens / prefillSec) : 0
          }
          patchPane((p) => {
            const tools = { ...p.tools }
            for (const call of toolCalls) {
              if (!tools[call.id]) {
                tools[call.id] = { id: call.id, name: call.name, args: call.args, status: 'done', output: '', isError: false, startedAt: Date.now() }
              }
            }
            return {
              ...p,
              live: null,
              streaming: false,
              status: 'thinking',
              speeds,
              messages: [
                ...p.messages,
                {
                  id: uid('a'),
                  role: 'assistant',
                  text,
                  thinking: thinking || undefined,
                  toolCalls: toolCalls.length ? toolCalls : undefined,
                  images: images.length ? images : undefined,
                  timestamp: Number(msg.timestamp) || Date.now(),
                  model: msg.model,
                  provider: msg.provider,
                  usage: usage
                    ? {
                        input: usage.input ?? 0,
                        output: usage.output ?? 0,
                        reasoning: usage.reasoning ?? 0,
                        cacheRead: usage.cacheRead ?? 0,
                        cacheWrite: usage.cacheWrite ?? 0,
                        totalTokens: usage.totalTokens ?? 0,
                        cost: usage.cost?.total ?? 0
                      }
                    : undefined,
                  error: msg.errorMessage
                }
              ],
              tools,
              activityAt: Date.now()
            }
          })
        } else if (msg.role === 'toolResult') {
          const images = imageBlocksOf(msg.content)
          patchPane((p) => ({
            ...p,
            tools: {
              ...p.tools,
              [msg.toolCallId]: {
                id: msg.toolCallId,
                name: msg.toolName,
                args: p.tools[msg.toolCallId]?.args ?? {},
                status: msg.isError ? 'error' : 'done',
                output: extractText(msg.content),
                images: images.length ? images : undefined,
                details: msg.details,
                isError: Boolean(msg.isError),
                startedAt: p.tools[msg.toolCallId]?.startedAt ?? Date.now()
              }
            }
          }))
        }
        // 助手消息一完成就回读统计：工具还在执行时，上下文占用也能立刻反映这条回答
        if (msg.role === 'assistant') {
          void refreshPaneStats(paneId)
          // 速率**不清零、不超时**：token 计数只在 message_end 的 usage 里给，一条消息算一次，
          // 生成中永远是 0。以前“再留 6 秒就清掉”加上下一条消息归零，等于这个值只在
          // 用户看不到的那几秒里存在过（手机端同一个问题，改成粘住最后一次才能看见）。
          // 界面要区分“在生成”请看运行态提示，不是看这里有没有数。
        }
        break
      }
      case 'turn_end': {
        // 每轮（回答 + 工具结果）结束就刷新，而不是等整个 agent 结束
        void refreshPaneStats(paneId)
        break
      }
      case 'tool_execution_start': {
        patchPane((p) => ({
          ...p,
          tools: {
            ...p.tools,
            [event.toolCallId]: {
              id: event.toolCallId,
              name: event.toolName,
              args: event.args ?? {},
              status: 'running',
              output: '',
              isError: false,
              startedAt: Date.now()
            }
          }
        }))
        break
      }
      case 'tool_execution_update': {
        patchPane((p) => {
          const existing = p.tools[event.toolCallId]
          if (!existing) return p
          return {
            ...p,
            tools: { ...p.tools, [event.toolCallId]: { ...existing, output: extractText(event.partialResult?.content) || existing.output } }
          }
        })
        break
      }
      case 'tool_execution_end': {
        patchPane((p) => {
          const existing = p.tools[event.toolCallId]
          const output = extractText(event.result?.content)
          const images = imageBlocksOf(event.result?.content)
          return {
            ...p,
            tools: {
              ...p.tools,
              [event.toolCallId]: {
                id: event.toolCallId,
                name: event.toolName,
                args: event.args ?? existing?.args ?? {},
                status: event.isError ? 'error' : 'done',
                output: output || existing?.output || '',
                images: images.length ? images : existing?.images,
                details: event.result?.details,
                isError: Boolean(event.isError),
                durationMs: event.durationMs,
                startedAt: existing?.startedAt ?? Date.now()
              }
            }
          }
        })
        break
      }
      case 'agent_end': {
        if (!event.willRetry) {
          patchPane((p) => ({
            ...p,
            streaming: false,
            live: null,
            status: p.status === 'error' ? 'error' : 'idle',
            activityAt: Date.now()
          }))
          void refreshPaneStats(paneId)
          void get().refreshSessions()
        }
        break
      }
      case 'agent_settled': {
        patchPane((p) => ({
          ...p,
          streaming: false,
          live: null,
          status: p.status === 'error' ? 'error' : 'idle',
          activityAt: Date.now()
        }))
        void resyncPane(paneId)
        void refreshPaneStats(paneId)
        void get().refreshSessions()
        break
      }
      case 'queue_update': {
        patchPane((p) => ({ ...p, queue: { steering: event.steering ?? [], followUp: event.followUp ?? [] } }))
        break
      }
      case 'thinking_level_changed': {
        patchPane((p) => ({ ...p, thinkingLevel: event.level }))
        break
      }
      case 'session_info_changed': {
        if (event.name) patchPane((p) => ({ ...p, title: event.name }))
        break
      }
      case 'compaction_start': {
        get().toast('info', '正在压缩上下文…')
        break
      }
      case 'compaction_end': {
        if (event.aborted) get().toast('warning', '上下文压缩已取消')
        else if (event.errorMessage) get().toast('error', `压缩失败：${event.errorMessage}`)
        else get().toast('success', '上下文压缩完成')
        void resyncPane(paneId)
        void refreshPaneStats(paneId)
        break
      }
      case 'auto_retry_start': {
        get().toast('warning', `请求失败，${Math.round((event.delayMs ?? 1000) / 1000)} 秒后重试（${event.attempt}/${event.maxAttempts}）`)
        break
      }
      case 'auto_retry_end': {
        if (!event.success) {
          const message = String(event.finalError ?? '未知错误')
          // 用户主动中止时 pi 也是 success:false，finalError 固定是 "Retry cancelled"。
          // 这不是故障：若把 pane 标成 error，之后连重新打开这个会话都会被 finish() 拒掉。
          if (/^retry cancelled$/i.test(message.trim())) {
            patchPane((p) => ({ ...p, status: 'idle', streaming: false, live: null, error: undefined, activityAt: Date.now() }))
            break
          }
          get().toast('error', `重试失败：${message}`)
          patchPane((p) => ({ ...p, status: 'error', streaming: false, live: null, error: message, activityAt: Date.now() }))
        }
        break
      }
      case 'extension_ui_request': {
        get().handleExtensionUi(paneId, event as ExtensionUiRequest)
        break
      }
      case 'extension_ui_resolved': {
        // 另一台设备答完了 → 这张卡片作废。**按 id 匹配**：别把之后新来的询问误清掉。
        const id = String(event.id ?? '')
        patchPane((p) => (p.pendingUi && p.pendingUi.id === id ? { ...p, pendingUi: undefined } : p))
        break
      }
      case 'process_exit': {
        // **不许只用退出码**。主进程已经把 stderr 尾部发过来了（`piManager.emitExit`），
        // 而 pi 自己崩的时候能说得清原因的东西全在这里头。
        // 只在异常退出时拼上（正常退出码不添噪）；单行、截断，完整尾部在 `%APPDATA%\pi-studio\logs\pi-exit.log`。
        const base =
          event.error || (event.code ? `pi 进程退出（code=${event.code}）` : 'pi 进程已结束')
        const abnormal = Boolean(event.error) || (typeof event.code === 'number' && event.code !== 0)
        const tailLine = abnormal
          ? String(event.stderr || '')
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .pop() || ''
          : ''
        patchPane((p) => ({
          ...p,
          streaming: false,
          live: null,
          status: 'error',
          error: tailLine ? `${base} · ${tailLine.slice(0, 300)}` : base,
          activityAt: Date.now()
        }))
        break
      }
      case 'process_stderr': {
        if (import.meta.env.DEV) console.debug('[pi stderr]', event.stderr)
        break
      }
      case 'protocol_error': {
        get().toast('error', '收到无法解析的 pi 协议消息')
        break
      }
      default:
        break
    }
  },

  handleExtensionUi: (paneId, request) => {
    if (request.method === 'notify') {
      get().toast(request.notifyType === 'error' ? 'error' : request.notifyType === 'warning' ? 'warning' : 'info', request.message || '')
      return
    }
    if (request.method === 'setStatus' || request.method === 'setWidget' || request.method === 'setTitle' || request.method === 'set_editor_text') {
      return
    }
    const pending: PendingUi = {
      id: request.id,
      method: request.method,
      title: request.title,
      message: request.message,
      options: request.options,
      placeholder: request.placeholder,
      prefill: request.prefill
    }
    set((state) => ({
      panes: state.panes.map((p) => (p.id === paneId ? { ...p, pendingUi: pending } : p))
    }))
  }
}))

/** pi `--thinking` 接受的等级（见 pi --help），用来挡住设置里的旧值 */
const THINKING_IDS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

async function startPane(paneId: string, sessionFile?: string): Promise<void> {
  const state = useApp.getState()
  const pane = state.panes.find((p) => p.id === paneId)
  if (!pane) return
  // 新建对话沿用「上次用的模型 / 思考等级」；从历史打开的会话由 pi 按会话文件恢复，不覆盖
  const fresh = !sessionFile
  const lastModel = state.settings.lastModel?.trim()
  const lastThinking = state.settings.lastThinking?.trim()
  const knownModel = fresh && lastModel && state.providers.some((p) => p.models.some((m) => m.key === lastModel))
  // 只有 pi 认的等级才透传，避免旧值把启动搞崩
  const thinking = fresh && lastThinking && THINKING_IDS.includes(lastThinking) ? lastThinking : undefined
  try {
    const started = await window.piStudio.pi.start(paneId, {
      cwd: pane.projectPath,
      sessionFile,
      modelKey: knownModel ? lastModel : undefined,
      thinkingLevel: thinking,
      // 始终把桌面标题带给手机端：新对话是「新对话」，从历史打开的是会话名，避免落回文件夹名
      title: pane.title
    })
    useApp.setState((s) => ({
      panes: s.panes.map((p) =>
        p.id === paneId
          ? {
              ...p,
              status: 'idle',
              sessionId: started.sessionId,
              sessionFile: started.sessionFile
            }
          : p
      )
    }))
    await hydratePane(paneId)
    if (started.localWarning) useApp.getState().toast('warning', started.localWarning)
    if (fresh) void ensureReachableModel(paneId)
    void useApp.getState().refreshSessions()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    useApp.setState((s) => ({
      panes: s.panes.map((p) => (p.id === paneId ? { ...p, status: 'error', error: message } : p))
    }))
    useApp.getState().toast('error', `pi 启动失败：${message}`)
  }
}

async function hydratePane(paneId: string): Promise<void> {
  const client = window.piStudio
  try {
    const [stateRes, messagesRes, modelsRes, levelsRes, statsRes] = await Promise.all([
      client.pi.command(paneId, { type: 'get_state' }),
      client.pi.command(paneId, { type: 'get_messages' }),
      client.pi.command(paneId, { type: 'get_available_models' }),
      client.pi.command(paneId, { type: 'get_available_thinking_levels' }),
      client.pi.command(paneId, { type: 'get_session_stats' })
    ])
    const stateData = stateRes.data ?? {}
    const { messages, tools } = normalizeMessages(messagesRes.data?.messages ?? [])
    const models = (modelsRes.data?.models ?? []).map((m: ModelInfo) => ({ ...m, key: `${m.provider}/${m.id}` }))
    const model = stateData.model ? { ...stateData.model, key: `${stateData.model.provider}/${stateData.model.id}` } : undefined
    useApp.setState((s) => ({
      panes: s.panes.map((p) =>
        p.id === paneId
          ? {
              ...p,
              sessionId: stateData.sessionId ?? p.sessionId,
              sessionFile: stateData.sessionFile ?? p.sessionFile,
              title: stateData.sessionName || p.title,
              model: model ?? p.model,
              models: models.length ? models : p.models,
              thinkingLevel: stateData.thinkingLevel ?? p.thinkingLevel,
              thinkingLevels: levelsRes.data?.levels ?? p.thinkingLevels,
              messages,
              tools: { ...tools },
              stats: statsFrom(statsRes.data) ?? p.stats,
              status: 'idle'
            }
          : p
      )
    }))
    // 第一次跑这个版本时还没有「上次使用」记录，用当前这个会话的实际选择补上
    const s = useApp.getState()
    const hydrated = s.panes.find((p) => p.id === paneId)
    const patch: Partial<AppSettings> = {}
    if (!s.settings.lastModel && hydrated?.model?.key) patch.lastModel = hydrated.model.key
    if (!s.settings.lastThinking && hydrated?.thinkingLevel) patch.lastThinking = hydrated.thinkingLevel
    if (Object.keys(patch).length > 0) void s.updateSettings(patch)
  } catch (error) {
    useApp.getState().toast('warning', `会话同步不完整：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 新建对话后确认当前模型可达：上次用的模型可能对应没启动的本地服务，
 * 这时自动切到一个连得上的本地 / 局域网模型，免得第一条消息必然失败。
 */
async function ensureReachableModel(paneId: string): Promise<void> {
  const state = useApp.getState()
  const pane = state.panes.find((p) => p.id === paneId)
  const current = pane?.model
  if (!current) return
  const provider = state.providers.find((p) => p.id === current.provider)
  if (!provider) return
  // 只探测本地 / 局域网端点；云端 API 不主动打请求，避免误判和多余调用
  if (!provider.local && !isLocalEndpoint(provider.baseUrl)) return
  const failed = await window.piStudio.models.probe(provider.id).catch(() => null)
  if (!failed || failed.ok) return

  const others = state.providers.filter(
    (p) => p.id !== provider.id && p.models.length > 0 && (p.local || isLocalEndpoint(p.baseUrl))
  )
  const checked = await Promise.all(
    others.map(async (p) => ({ provider: p, probe: await window.piStudio.models.probe(p.id).catch(() => null) }))
  )
  const hit = checked.find((item) => item.probe?.ok)
  if (!hit) {
    useApp.getState().toast(
      'warning',
      `上次使用的模型连不上（${provider.name || provider.id}：${failed.error ?? '无响应'}），也没有其他已连接的本地模型`
    )
    return
  }
  const listed = hit.probe?.models ?? []
  const model = hit.provider.models.find((m) => listed.includes(m.id)) ?? hit.provider.models[0]
  await useApp.getState().setPaneModel(paneId, model.key, { quiet: true })
  useApp.getState().toast(
    'warning',
    `上次使用的模型连不上（${provider.name || provider.id}），本次已切到 ${hit.provider.name || hit.provider.id} · ${model.name || model.id}`
  )
}

async function resyncPane(paneId: string): Promise<void> {
  const pane = useApp.getState().panes.find((p) => p.id === paneId)
  if (!pane || pane.streaming) return
  try {
    const response = await window.piStudio.pi.command(paneId, { type: 'get_messages' })
    const { messages, tools } = normalizeMessages(response.data?.messages ?? [])
    useApp.setState((s) => ({
      panes: s.panes.map((p) => (p.id === paneId ? { ...p, messages, tools: { ...tools } } : p))
    }))
  } catch {
    // the run already ended; the event stream remains authoritative
  }
}

/** 会话工具写入队列：保证连续点击时的读改写顺序 */
let sessionToolsQueue: Promise<Record<string, SessionToolProfile>> = Promise.resolve({})

/** 流式上下文估算的节流时间戳 */
const liveContextAt = new Map<string, number>()
/**
 * 实时 token 速率的计时基准（与主进程 remote/index.ts 的 speeds 同一口径）：
 * startAt = message_start（预填充计时起点），firstAt = 首个 delta 到达（解码计时起点）。
 * 解码速度的权威数据在 message_end 的 usage.output，所以生成中 decode 一直是 0，
 * 生成刚结束的那几秒才有值；prefill = usage.input /（firstAt - startAt）。
 * 算出来后**一直保留到下一条消息算出新值**（不定时清零），否则界面永远抓不到它。
 */
const speedsStartAt = new Map<string, number>()
const speedsFirstAt = new Map<string, number>()
/** 统计回读去重：同一 pane 同时只跑一个请求，期间的新请求合并成一次补跑 */
const statsRefreshing = new Set<string>()
const statsRefreshQueued = new Set<string>()

async function refreshPaneStats(paneId: string): Promise<void> {
  if (statsRefreshing.has(paneId)) {
    statsRefreshQueued.add(paneId)
    return
  }
  statsRefreshing.add(paneId)
  try {
    const [statsRes, stateRes] = await Promise.all([
      window.piStudio.pi.command(paneId, { type: 'get_session_stats' }),
      window.piStudio.pi.command(paneId, { type: 'get_state' })
    ])
    useApp.setState((s) => ({
      panes: s.panes.map((p) =>
        p.id === paneId
          ? {
              ...p,
              stats: statsFrom(statsRes.data) ?? p.stats,
              sessionFile: stateRes.data?.sessionFile ?? p.sessionFile,
              title: stateRes.data?.sessionName || p.title
            }
          : p
      )
    }))
  } catch {
    // non-critical telemetry
  } finally {
    statsRefreshing.delete(paneId)
    if (statsRefreshQueued.delete(paneId)) void refreshPaneStats(paneId)
  }
}

export { startPane, hydratePane, resyncPane, applyTheme }
