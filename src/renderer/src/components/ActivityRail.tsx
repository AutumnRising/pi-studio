import { Boxes, Download, FileText, History, House, MessageSquare, Settings, SlidersHorizontal } from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'
import type { AppRoute } from '../lib/view-types'
import { PiMark } from './Logo'

const ITEMS: { route: AppRoute; label: string; icon: React.ReactNode }[] = [
  { route: 'home', label: '首页', icon: <House size={19} /> },
  { route: 'workbench', label: '工作台', icon: <MessageSquare size={19} /> },
  { route: 'history', label: '会话历史', icon: <History size={19} /> },
  { route: 'capabilities', label: '能力中心', icon: <Boxes size={19} /> },
  { route: 'context', label: '提示词设置', icon: <FileText size={19} /> },
  { route: 'models', label: '模型配置', icon: <SlidersHorizontal size={19} /> },
  { route: 'settings', label: '设置', icon: <Settings size={19} /> }
]

export function ActivityRail(): React.JSX.Element {
  const route = useApp((s) => s.route)
  const navigate = useApp((s) => s.navigate)
  const newChat = useApp((s) => s.newChat)
  const toast = useApp((s) => s.toast)
  const appVersion = useApp((s) => s.bootstrap?.appVersion ?? '')
  const setCommandOpen = useApp((s) => s.setCommandOpen)

  return (
    <nav className="rail" aria-label="主导航">
      <button className="rail-logo" title="Pi Studio — 回到工作台" onClick={() => navigate('workbench')}>
        <PiMark size={21} />
      </button>
      {ITEMS.map((item) => {
        const active = route === item.route
        return (
          <button
            key={item.route}
            className={cn('rail-btn', active && 'active')}
            title={item.label}
            aria-label={item.label}
            onClick={() => {
              if (item.route === 'workbench' && route === 'workbench') {
                void newChat()
              } else {
                navigate(item.route)
              }
            }}
          >
            {item.icon}
          </button>
        )
      })}
      <div className="rail-spacer" />
      <button className="rail-btn" title="命令面板 (Ctrl+K)" onClick={() => setCommandOpen(true)}>
        <span style={{ fontSize: 16, fontWeight: 600 }}>⌘</span>
      </button>
      <button
        className="rail-btn"
        title="检查更新"
        onClick={() => toast('info', `Pi Studio ${appVersion || '—'} · 已是最新版本`)}
      >
        <Download size={17} />
      </button>
      <div className="rail-sep" />
      <button className="avatar" title="本地账户" onClick={() => navigate('settings')}>
        P
      </button>
    </nav>
  )
}
