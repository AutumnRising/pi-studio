import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Coins,
  Copy,
  FolderOpen,
  Gauge,
  Keyboard,
  Minus,
  Moon,
  PanelBottom,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  Redo2,
  Settings,
  Square,
  Sun,
  Undo2,
  X,
  Command,
  FilePlus2,
  Info,
  Github,
  Scissors,
  Clipboard,
  Maximize2,
  Minimize2
} from 'lucide-react'
import { useApp } from '../store/useApp'
import { PiMark } from './Logo'
import { formatTokens, cn } from '../lib/utils'

type MenuKey = 'file' | 'edit' | 'view' | 'help'

export function TitleBar(): React.JSX.Element {
  const route = useApp((s) => s.route)
  const panes = useApp((s) => s.panes)
  const activePaneId = useApp((s) => s.activePaneId)
  const setActivePane = useApp((s) => s.setActivePane)
  const closePane = useApp((s) => s.closePane)
  const newChat = useApp((s) => s.newChat)
  const navigate = useApp((s) => s.navigate)
  const addProject = useApp((s) => s.addProject)
  const toggleSidebar = useApp((s) => s.toggleSidebar)
  const sidebarCollapsed = useApp((s) => s.sidebarCollapsed)
  const toggleBottom = useApp((s) => s.toggleBottomPanel)
  const bottomOpen = useApp((s) => s.bottomOpen)
  const toggleRight = useApp((s) => s.toggleRightPanel)
  const rightOpen = useApp((s) => s.rightPanelOpen)
  const theme = useApp((s) => s.settings.theme)
  const toggleTheme = useApp((s) => s.toggleTheme)
  const compactPane = useApp((s) => s.compactPane)
  const setCommandOpen = useApp((s) => s.setCommandOpen)
  const setShortcuts = useApp((s) => s.setShortcutsOpen)
  const toast = useApp((s) => s.toast)

  const [menu, setMenu] = useState<MenuKey | null>(null)
  const [maximized, setMaximized] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const activePane = panes.find((p) => p.id === activePaneId)
  const tokens = activePane?.stats?.tokens.total ?? 0
  const percent = activePane?.stats?.contextUsage?.percent ?? 0

  useEffect(() => {
    void window.piStudio.window.isMaximized().then(setMaximized)
    return window.piStudio.window.onMaximizedChange(setMaximized)
  }, [])

  useEffect(() => {
    if (!menu) return
    const onDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [menu])

  const run = (fn: () => void): void => {
    setMenu(null)
    fn()
  }

  const copySelection = (): void => {
    const text = window.getSelection()?.toString() ?? ''
    if (text) void navigator.clipboard.writeText(text)
    else toast('info', '没有选中的文本')
    setMenu(null)
  }

  return (
    <header className="titlebar" ref={menuRef}>
      <div className="titlebar-left">
        {/* 侧栏开关固定在窗口左上角，侧栏收起后依然可点开 */}
        <button
          className={cn('icon-button sidebar-toggle', !sidebarCollapsed && 'active')}
          title={sidebarCollapsed ? '展开侧边栏 (Ctrl+Shift+B)' : '收起侧边栏 (Ctrl+Shift+B)'}
          aria-pressed={!sidebarCollapsed}
          onClick={toggleSidebar}
        >
          {sidebarCollapsed ? <PanelLeft size={16} /> : <PanelLeftClose size={16} />}
        </button>
        <span className="tb-divider" />
        <div className="titlebar-history">
          <button
            className="icon-button tiny"
            title={route === 'workbench' ? '已在工作台' : '返回工作台'}
            disabled={route === 'workbench'}
            onClick={() => navigate('workbench')}
          >
            <ArrowLeft size={15} />
          </button>
          <button className="icon-button tiny" title="前进" disabled>
            <ArrowRight size={15} />
          </button>
        </div>
        <div className="titlebar-logo">
          <PiMark size={17} />
        </div>
        <div className="menu-bar">
          <MenuRoot label="文件" open={menu === 'file'} onOpen={() => setMenu(menu === 'file' ? null : 'file')}>
            <MenuEntry icon={<FilePlus2 size={14} />} label="新建对话" kbd="Ctrl N" onClick={() => run(() => void newChat())} />
            <MenuEntry icon={<FolderOpen size={14} />} label="打开项目…" kbd="Ctrl O" onClick={() => run(() => void addProject())} />
            <div className="menu-sep" />
            <MenuEntry icon={<Settings size={14} />} label="设置" kbd="Ctrl ," onClick={() => run(() => navigate('settings'))} />
          </MenuRoot>
          <MenuRoot label="编辑" open={menu === 'edit'} onOpen={() => setMenu(menu === 'edit' ? null : 'edit')}>
            <MenuEntry icon={<Undo2 size={14} />} label="撤销" kbd="Ctrl Z" onClick={() => run(() => document.execCommand('undo'))} />
            <MenuEntry icon={<Redo2 size={14} />} label="重做" kbd="Ctrl Y" onClick={() => run(() => document.execCommand('redo'))} />
            <div className="menu-sep" />
            <MenuEntry icon={<Scissors size={14} />} label="剪切" kbd="Ctrl X" onClick={() => run(() => document.execCommand('cut'))} />
            <MenuEntry icon={<Copy size={14} />} label="复制" kbd="Ctrl C" onClick={() => run(copySelection)} />
            <MenuEntry icon={<Clipboard size={14} />} label="粘贴" kbd="Ctrl V" onClick={() => run(() => document.execCommand('paste'))} />
          </MenuRoot>
          <MenuRoot label="视图" open={menu === 'view'} onOpen={() => setMenu(menu === 'view' ? null : 'view')}>
            <MenuEntry icon={<Command size={14} />} label="命令面板" kbd="Ctrl K" onClick={() => run(() => setCommandOpen(true))} />
            <div className="menu-sep" />
            <MenuEntry icon={<PanelLeft size={14} />} label="切换侧栏" kbd="Ctrl Shift B" onClick={() => run(toggleSidebar)} />
            <MenuEntry icon={<PanelBottom size={14} />} label="切换底部面板" kbd="Ctrl J" onClick={() => run(() => toggleBottom())} />
            <MenuEntry icon={<PanelRight size={14} />} label="切换右侧面板" kbd="Ctrl B" onClick={() => run(() => toggleRight())} />
            <div className="menu-sep" />
            <MenuEntry
              icon={theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
              onClick={() => run(() => void toggleTheme())}
            />
          </MenuRoot>
          <MenuRoot label="帮助" open={menu === 'help'} onOpen={() => setMenu(menu === 'help' ? null : 'help')}>
            <MenuEntry icon={<Keyboard size={14} />} label="键盘快捷键" onClick={() => run(() => setShortcuts(true))} />
            <MenuEntry
              icon={<Github size={14} />}
              label="pi 项目主页"
              onClick={() => run(() => void window.piStudio.app.openExternal('https://github.com/earendil-works/pi'))}
            />
            <MenuEntry
              icon={<Info size={14} />}
              label="关于 Pi Studio"
              onClick={() => run(() => navigate('settings'))}
            />
          </MenuRoot>
        </div>
      </div>

      <div className="titlebar-tabs">
        {route === 'workbench' &&
          panes.map((pane) => (
            <div
              key={pane.id}
              className={cn('titlebar-tab', pane.id === activePaneId && 'active')}
              onClick={() => setActivePane(pane.id)}
              title={`${pane.projectName} · ${pane.title}`}
            >
              <span className="tab-dot" style={{ background: `var(--tint-${pane.color})` }} />
              <span className="tab-title">{pane.title}</span>
              <button
                className="tab-close"
                title="关闭对话"
                onClick={(event) => {
                  event.stopPropagation()
                  void closePane(pane.id)
                }}
              >
                <X size={11} />
              </button>
            </div>
          ))}
        {route === 'workbench' && (
          <button className="icon-button tiny" title="新建对话 (Ctrl+N)" onClick={() => void newChat()}>
            <FilePlus2 size={14} />
          </button>
        )}
      </div>

      <div className="titlebar-actions">
        {route === 'workbench' && activePane && (
          <>
            <button className="tb-pill" title="本会话 Token 用量" onClick={() => toggleRight(true, 'context')}>
              <Coins size={12} />
              {formatTokens(tokens)}
            </button>
            <button className="tb-pill" title="上下文占用" onClick={() => toggleRight(true, 'context')}>
              <Gauge size={12} />
              {Math.round(percent)}%
            </button>
            <span className="tb-divider" />
            <button className="btn sm ghost" onClick={() => void compactPane(activePane.id)} title="压缩上下文">
              压缩
            </button>
          </>
        )}
        <button
          className={cn('icon-button', bottomOpen && 'active')}
          title="底部终端面板 (Ctrl+J)"
          onClick={() => toggleBottom()}
        >
          <PanelBottom size={15} />
        </button>
        <button
          className={cn('icon-button', rightOpen && 'active')}
          title="右侧面板"
          onClick={() => toggleRight()}
        >
          <PanelRight size={15} />
        </button>
        <button className="icon-button" title="切换主题" onClick={() => void toggleTheme()}>
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>

      <div className="win-controls">
        <button className="win-btn" title="最小化" onClick={() => void window.piStudio.window.minimize()}>
          <Minus size={14} />
        </button>
        <button
          className="win-btn"
          title={maximized ? '还原' : '最大化'}
          onClick={() => void window.piStudio.window.toggleMaximize()}
        >
          {maximized ? <Minimize2 size={12} /> : <Square size={11} />}
        </button>
        <button className="win-btn close" title="关闭" onClick={() => void window.piStudio.window.close()}>
          <X size={14} />
        </button>
      </div>
    </header>
  )
}

function MenuRoot({
  label,
  open,
  onOpen,
  children
}: {
  label: string
  open: boolean
  onOpen: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="menu-root">
      <button className={cn('menu-trigger', open && 'open')} onClick={onOpen}>
        {label}
      </button>
      {open && <div className="menu-dropdown">{children}</div>}
    </div>
  )
}

function MenuEntry({
  icon,
  label,
  kbd,
  onClick
}: {
  icon?: React.ReactNode
  label: string
  kbd?: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button className="menu-entry" onClick={onClick}>
      <span style={{ width: 15, display: 'grid', placeItems: 'center', color: 'var(--text-faint)' }}>{icon}</span>
      <span>{label}</span>
      {kbd && <span className="kbd">{kbd}</span>}
    </button>
  )
}
