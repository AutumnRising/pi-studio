import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AppWindow,
  BookOpen,
  Boxes,
  Download,
  FileText,
  FolderPlus,
  GitBranch,
  History,
  Keyboard,
  Layers,
  LayoutGrid,
  MessageSquarePlus,
  Moon,
  PanelBottom,
  PanelRight,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  UserRound
} from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'

interface Command {
  id: string
  group: '会话' | '导航' | '视图' | '项目'
  title: string
  hint?: string
  icon: React.ReactNode
  run: () => void | Promise<void>
}

export function CommandPalette(): React.JSX.Element | null {
  const open = useApp((s) => s.commandOpen)
  const setOpen = useApp((s) => s.setCommandOpen)
  const navigate = useApp((s) => s.navigate)
  const newChat = useApp((s) => s.newChat)
  const addProject = useApp((s) => s.addProject)
  const projects = useApp((s) => s.projects)
  const openProject = useApp((s) => s.openProject)
  const toggleTheme = useApp((s) => s.toggleTheme)
  const settings = useApp((s) => s.settings)
  const toggleRight = useApp((s) => s.toggleRightPanel)
  const toggleBottom = useApp((s) => s.toggleBottomPanel)
  const setLayout = useApp((s) => s.setLayout)
  const setShortcutsOpen = useApp((s) => s.setShortcutsOpen)
  const setAgentHubOpen = useApp((s) => s.setAgentHubOpen)
  const refreshAll = useApp((s) => s.refreshAll)
  const activePaneId = useApp((s) => s.activePaneId)
  const closePane = useApp((s) => s.closePane)
  const panes = useApp((s) => s.panes)
  const pane = panes.find((p) => p.id === activePaneId)

  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      {
        id: 'new-chat',
        group: '会话',
        title: '新建对话',
        hint: 'Ctrl+N',
        icon: <MessageSquarePlus size={13} />,
        run: () => void newChat()
      },
      {
        id: 'close-pane',
        group: '会话',
        title: '关闭当前对话',
        hint: 'Ctrl+W',
        icon: <Trash2 size={13} />,
        run: () => (pane ? closePane(pane.id) : Promise.resolve())
      },
      {
        id: 'compact',
        group: '会话',
        title: '压缩当前会话上下文',
        icon: <Layers size={13} />,
        run: () => void useApp.getState().compactPane(pane?.id ?? '')
      },
      { id: 'home', group: '导航', title: '首页', hint: 'Ctrl+1', icon: <AppWindow size={13} />, run: () => navigate('home') },
      {
        id: 'workbench',
        group: '导航',
        title: '工作台',
        hint: 'Ctrl+2',
        icon: <LayoutGrid size={13} />,
        run: () => navigate('workbench')
      },
      {
        id: 'history',
        group: '导航',
        title: '会话历史',
        hint: 'Ctrl+3',
        icon: <History size={13} />,
        run: () => navigate('history')
      },
      {
        id: 'capabilities',
        group: '导航',
        title: '能力中心',
        hint: 'Ctrl+4',
        icon: <Boxes size={13} />,
        run: () => navigate('capabilities')
      },
      {
        id: 'context',
        group: '导航',
        title: '提示词设置',
        icon: <FileText size={13} />,
        run: () => navigate('context')
      },
      {
        id: 'models',
        group: '导航',
        title: '模型配置',
        hint: 'Ctrl+5',
        icon: <Sparkles size={13} />,
        run: () => navigate('models')
      },
      {
        id: 'settings',
        group: '导航',
        title: '设置',
        hint: 'Ctrl+,',
        icon: <SettingsIcon size={13} />,
        run: () => navigate('settings')
      },
      {
        id: 'theme',
        group: '视图',
        title: settings.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
        icon: settings.theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />,
        run: () => toggleTheme()
      },
      {
        id: 'right-panel',
        group: '视图',
        title: '切换右侧面板',
        hint: 'Ctrl+B',
        icon: <PanelRight size={13} />,
        run: () => toggleRight()
      },
      {
        id: 'bottom-panel',
        group: '视图',
        title: '切换底部终端',
        hint: 'Ctrl+J',
        icon: <PanelBottom size={13} />,
        run: () => toggleBottom()
      },
      {
        id: 'layout-single',
        group: '视图',
        title: '布局：单栏',
        icon: <LayoutGrid size={13} />,
        run: () => setLayout('single')
      },
      {
        id: 'layout-columns',
        group: '视图',
        title: '布局：左右分栏',
        icon: <LayoutGrid size={13} />,
        run: () => setLayout('columns')
      },
      {
        id: 'layout-rows',
        group: '视图',
        title: '布局：上下分屏',
        icon: <LayoutGrid size={13} />,
        run: () => setLayout('rows')
      },
      {
        id: 'layout-grid',
        group: '视图',
        title: '布局：四宫格',
        icon: <LayoutGrid size={13} />,
        run: () => setLayout('grid')
      },
      {
        id: 'add-project',
        group: '项目',
        title: '添加项目目录…',
        hint: 'Ctrl+O',
        icon: <FolderPlus size={13} />,
        run: () => addProject()
      },
      {
        id: 'agent-hub',
        group: '视图',
        title: 'Agent Hub（多智能体）',
        icon: <UserRound size={13} />,
        run: () => setAgentHubOpen(true)
      },
      {
        id: 'shortcuts',
        group: '视图',
        title: '键盘快捷键',
        icon: <Keyboard size={13} />,
        run: () => setShortcutsOpen(true)
      },
      {
        id: 'refresh',
        group: '视图',
        title: '刷新项目与技能',
        icon: <Activity size={13} />,
        run: () => refreshAll()
      },
      {
        id: 'terminal',
        group: '视图',
        title: '在终端中打开项目',
        icon: <Terminal size={13} />,
        run: () => toggleBottom(true)
      },
      {
        id: 'docs',
        group: '导航',
        title: 'Pi 文档',
        icon: <BookOpen size={13} />,
        run: () => void window.piStudio.app.openExternal('https://pi.dev/docs')
      },
      {
        id: 'download',
        group: '导航',
        title: '导出当前会话为 HTML',
        icon: <Download size={13} />,
        run: () => void useApp.getState().toast('info', '会话文件位于 ~/.pi/agent/sessions')
      }
    ]

    for (const project of projects.filter((p) => !p.archived)) {
      list.push({
        id: `project-${project.id}`,
        group: '项目',
        title: `打开项目：${project.name}`,
        hint: project.path,
        icon: <GitBranch size={13} />,
        run: () => openProject(project)
      })
    }
    return list
  }, [
    pane,
    projects,
    settings.theme,
    navigate,
    newChat,
    closePane,
    toggleTheme,
    toggleRight,
    toggleBottom,
    setLayout,
    addProject,
    setShortcutsOpen,
    setAgentHubOpen,
    refreshAll,
    openProject
  ])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return commands
    return commands.filter((cmd) => `${cmd.title} ${cmd.hint ?? ''} ${cmd.group}`.toLowerCase().includes(q))
  }, [commands, query])

  useEffect(() => {
    setIndex((prev) => (prev >= filtered.length ? 0 : prev))
  }, [filtered.length])

  if (!open) return null

  const execute = (command?: Command): void => {
    if (!command) return
    setOpen(false)
    void command.run()
  }

  const groups = filtered.reduce<Record<string, Command[]>>((acc, cmd) => {
    acc[cmd.group] = acc[cmd.group] ?? []
    acc[cmd.group].push(cmd)
    return acc
  }, {})

  let flatIndex = -1

  return (
    <div className="overlay" onMouseDown={() => setOpen(false)}>
      <div className="palette" onMouseDown={(event) => event.stopPropagation()}>
        <div className="palette-input">
          <Search size={15} style={{ color: 'var(--text-faint)' }} />
          <input
            ref={inputRef}
            value={query}
            placeholder="搜索命令、页面或项目…"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setOpen(false)
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setIndex((prev) => (prev + 1) % Math.max(filtered.length, 1))
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setIndex((prev) => (prev - 1 + filtered.length) % Math.max(filtered.length, 1))
              }
              if (event.key === 'Enter') execute(filtered[index])
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="palette-list">
          {filtered.length === 0 && <div className="palette-group">没有匹配的命令</div>}
          {Object.entries(groups).map(([group, items]) => (
            <div key={group}>
              <div className="palette-group">{group}</div>
              {items.map((cmd) => {
                flatIndex += 1
                const active = flatIndex === index
                return (
                  <button
                    key={cmd.id}
                    className={cn('palette-item', active && 'active')}
                    onMouseEnter={() => setIndex(filtered.indexOf(cmd))}
                    onClick={() => execute(cmd)}
                  >
                    <span className="palette-ico">{cmd.icon}</span>
                    <span>{cmd.title}</span>
                    {cmd.hint && <span className="palette-hint">{cmd.hint}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <div className="palette-foot">
          <span>↑↓ 选择</span>
          <span>Enter 执行</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  )
}
