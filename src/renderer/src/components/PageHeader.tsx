import { ArrowLeft, Boxes, FileText, History, House, LayoutDashboard, Moon, Search, Settings, SlidersHorizontal, Sun } from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'
import type { AppRoute } from '../lib/view-types'

/** 页面名称只在这里维护一份：导航按钮与左上角标题共用，避免两处不同步 */
const PAGES: { route: Exclude<AppRoute, 'workbench'>; label: string; icon: React.ReactNode }[] = [
  { route: 'home', label: '首页', icon: <House size={14} /> },
  { route: 'history', label: '会话历史', icon: <History size={14} /> },
  { route: 'capabilities', label: '能力中心', icon: <Boxes size={14} /> },
  { route: 'context', label: '提示词设置', icon: <FileText size={14} /> },
  { route: 'models', label: '模型配置', icon: <SlidersHorizontal size={14} /> },
  { route: 'settings', label: '设置', icon: <Settings size={14} /> }
]

const NAV: { route: AppRoute; label: string; icon: React.ReactNode }[] = [
  { route: 'workbench', label: '工作台', icon: <LayoutDashboard size={14} /> },
  ...PAGES
]

const TITLES = Object.fromEntries(
  PAGES.map((page) => [page.route, { title: page.label, icon: page.icon }])
) as Record<Exclude<AppRoute, 'workbench'>, { title: string; icon: React.ReactNode }>

export function PageHeader({ route }: { route: Exclude<AppRoute, 'workbench'> }): React.JSX.Element {
  const navigate = useApp((s) => s.navigate)
  const theme = useApp((s) => s.settings.theme)
  const toggleTheme = useApp((s) => s.toggleTheme)
  const setCommandOpen = useApp((s) => s.setCommandOpen)
  const meta = TITLES[route]

  return (
    <div className="page-header">
      <div className="page-header-left">
        <button className="icon-button" title="返回工作台" onClick={() => navigate('workbench')}>
          <ArrowLeft size={16} />
        </button>
        <div className="page-header-title">
          <span style={{ color: 'var(--text-3)', display: 'grid', placeItems: 'center' }}>{meta.icon}</span>
          {meta.title}
        </div>
      </div>
      <nav className="page-nav">
        {NAV.map((item) => (
          <button
            key={item.route}
            className={cn('page-nav-btn', item.route === route && 'active')}
            onClick={() => navigate(item.route)}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </nav>
      <div className="page-header-right">
        <button className="icon-button" title="搜索 (Ctrl+K)" onClick={() => setCommandOpen(true)}>
          <Search size={15} />
        </button>
        <button className="icon-button" title="切换主题" onClick={() => void toggleTheme()}>
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </div>
  )
}
