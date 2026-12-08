import { useEffect } from 'react'
import type { SessionSummary } from '@shared/types'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { useApp } from './store/useApp'
import { useContextMenu } from './store/contextMenu'
import { TitleBar } from './components/TitleBar'
import { ActivityRail } from './components/ActivityRail'
import { Sidebar } from './components/Sidebar'
import { PageHeader } from './components/PageHeader'
import { Workbench } from './components/Workbench'
import { CommandPalette } from './components/CommandPalette'
import { ShortcutsDialog } from './components/ShortcutsDialog'
import { FileViewer } from './components/FileViewer'
import { AgentHub } from './components/AgentHub'
import { ContextMenuHost } from './components/ContextMenu'
import { HomePage } from './pages/HomePage'
import { HistoryPage } from './pages/HistoryPage'
import { ModelsPage } from './pages/ModelsPage'
import { CapabilitiesPage } from './pages/CapabilitiesPage'
import { ContextDocsPage } from './pages/ContextDocsPage'
import { SettingsPage } from './pages/SettingsPage'
import { cn } from './lib/utils'
import { useTextContextMenu } from './lib/useTextContextMenu'

function ToastStack(): React.JSX.Element {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)

  return (
    <div className="toast-stack">
      {toasts.map((toast) => (
        <div key={toast.id} className={cn('toast', toast.kind)}>
          <span style={{ display: 'grid', placeItems: 'center', marginTop: 1 }}>
            {toast.kind === 'success' ? (
              <CheckCircle2 size={14} />
            ) : toast.kind === 'error' ? (
              <XCircle size={14} />
            ) : toast.kind === 'warning' ? (
              <AlertTriangle size={14} />
            ) : (
              <Info size={14} />
            )}
          </span>
          <span style={{ flex: 1 }}>{toast.text}</span>
          <button className="icon-button tiny" onClick={() => dismiss(toast.id)}>
            <X size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}

export function App(): React.JSX.Element {
  const booted = useApp((s) => s.booted)
  const bootError = useApp((s) => s.bootError)
  const init = useApp((s) => s.init)
  const route = useApp((s) => s.route)
  const sidebarCollapsed = useApp((s) => s.sidebarCollapsed)

  useTextContextMenu()

  useEffect(() => {
    void init()
  }, [init])

  /** pi 的事件流是会话状态的权威来源。 */
  useEffect(() => {
    return window.piStudio.pi.onEvent(({ paneId, event }) => {
      useApp.getState().handlePiEvent(paneId, event)
    })
  }, [])

  /** 手机端请求打开历史会话 / 新建对话：仍走桌面端自己的 pane 初始化路径。 */
  useEffect(() => {
    return window.piStudio.remote.onAction(async (action) => {
      const state = useApp.getState()
      const finish = (paneId: string | null): { ok: boolean; paneId?: string; error?: string } => {
        if (!paneId) return { ok: false, error: '没有创建对话' }
        const pane = useApp.getState().panes.find((item) => item.id === paneId)
        if (pane?.status === 'error') return { ok: false, error: pane.error || 'pi 启动失败' }
        return { ok: true, paneId }
      }
      if (action.action === 'open-session') {
        if (!action.file || !action.cwd) return { ok: false, error: '缺少会话信息' }
        const session: SessionSummary = {
          id: '',
          file: action.file,
          cwd: action.cwd,
          title: action.title || '会话',
          createdAt: 0,
          updatedAt: Date.now(),
          messageCount: 0,
          tokens: 0,
          cost: 0
        }
        return finish(await state.selectSession(session))
      }
      if (action.action === 'new-session') {
        const project = useApp.getState().projects.find((item) => item.id === action.projectId)
        if (!project) return { ok: false, error: '电脑上找不到该项目' }
        if (project.archived) await useApp.getState().archiveProject(project.id, false)
        return finish(await useApp.getState().newChat(project.path))
      }
      if (action.action === 'close-pane') {
        const paneId = action.paneId
        if (!paneId) return { ok: false, error: '缺少对话 id' }
        if (!useApp.getState().panes.some((item) => item.id === paneId)) {
          // 已经关掉了：当作成功，手机端只是列表还没刷新
          return { ok: true, paneId }
        }
        await useApp.getState().closePane(paneId)
        return { ok: true, paneId }
      }
      if (action.action === 'reload-pane') {
        const paneId = action.paneId
        if (!paneId) return { ok: false, error: '缺少对话 id' }
        if (!useApp.getState().panes.some((item) => item.id === paneId)) {
          return { ok: false, error: '电脑上没有这个对话（可能已经关掉了）' }
        }
        // reloadPane 自己会把窗格置成 starting 并 toast / 写错误，这里只回"有没有受理"
        await useApp.getState().reloadPane(paneId)
        const now = useApp.getState().panes.find((item) => item.id === paneId)
        return now?.status === 'error'
          ? { ok: false, error: '电脑上重新加载失败了，请在电脑端看一眼' }
          : { ok: true, paneId }
      }
      if (action.action === 'add-project') {
        if (!action.path) return { ok: false, error: '缺少文件夹路径' }
        const project = await useApp.getState().adoptProject(action.path)
        // 回执的 id 由 preload 改写成动作 id，主进程按路径回查项目
        if (action.name && action.name !== project.name) {
          await useApp.getState().renameProject(project.id, action.name)
        }
        return { ok: true }
      }
      return { ok: false, error: '不支持的操作' }
    })
  }, [])

  /** 主进程菜单（应用菜单栏 / 快捷键）转发到渲染进程。 */
  useEffect(() => {
    return window.piStudio.app.onMenuCommand((command) => {
      const state = useApp.getState()
      switch (command) {
        case 'file.newChat':
          void state.newChat()
          break
        case 'file.openProject':
          void state.addProject()
          break
        case 'app.settings':
          state.navigate('settings')
          break
        case 'view.commandPalette':
          state.setCommandOpen(true)
          break
        case 'view.toggleSidebar':
          state.toggleSidebar()
          break
        case 'view.toggleBottomPanel':
          state.toggleBottomPanel()
          break
        case 'view.toggleRightPanel':
          state.toggleRightPanel()
          break
        case 'view.theme':
          void state.toggleTheme()
          break
        case 'help.shortcuts':
          state.setShortcutsOpen(true)
          break
        case 'help.about':
          state.navigate('settings')
          break
        default:
          break
      }
    })
  }, [])

  /** 渲染进程内的快捷键（主进程已拦截带修饰键的组合，这里做兜底）。 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const state = useApp.getState()
      const mod = event.ctrlKey || event.metaKey
      if (event.key === 'Escape') {
        // 右键菜单自己处理 Esc（capture 阶段），这里避免同时触发“停止生成”
        if (useContextMenu.getState().menu) return
        // 优先关闭浮层；没有浮层时才把 Esc 当成“停止生成”
        if (state.commandOpen) {
          state.setCommandOpen(false)
          return
        }
        if (state.shortcutsOpen) {
          state.setShortcutsOpen(false)
          return
        }
        if (state.agentHubOpen) {
          state.setAgentHubOpen(false)
          return
        }
        const pane = state.panes.find((p) => p.id === state.activePaneId)
        if (pane?.streaming) void state.stopPane(pane.id)
        return
      }
      if (!mod) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        state.setCommandOpen(true)
      } else if (key === 'n') {
        event.preventDefault()
        void state.newChat()
      } else if (key === 'o') {
        event.preventDefault()
        void state.addProject()
      } else if (key === 'b') {
        event.preventDefault()
        state.toggleRightPanel()
      } else if (key === 'j') {
        event.preventDefault()
        state.toggleBottomPanel()
      } else if (key === ',') {
        event.preventDefault()
        state.navigate('settings')
      } else if (key === '/') {
        event.preventDefault()
        state.setShortcutsOpen(true)
      } else if (key === 'r') {
        event.preventDefault()
        void state.refreshAll()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!booted) {
    return (
      <div className="boot-screen">
        <div className="boot-logo">π</div>
        <div className="boot-text">正在连接 pi 运行时…</div>
      </div>
    )
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <ActivityRail />
        {!sidebarCollapsed && <Sidebar />}
        {route === 'workbench' ? (
          <Workbench />
        ) : (
          <div className="page-shell">
            <PageHeader route={route} />
            {route === 'home' && <HomePage />}
            {route === 'history' && <HistoryPage />}
            {route === 'models' && <ModelsPage />}
            {route === 'capabilities' && <CapabilitiesPage />}
            {route === 'context' && <ContextDocsPage />}
            {route === 'settings' && <SettingsPage />}
          </div>
        )}
      </div>

      {bootError && (
        <div className="boot-error">
          <AlertTriangle size={13} /> 初始化不完整：{bootError}
        </div>
      )}

      <CommandPalette />
      <ShortcutsDialog />
      <AgentHub />
      <FileViewer />
      <ContextMenuHost />
      <ToastStack />
    </div>
  )
}
