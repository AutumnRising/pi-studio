import { useMemo, useState } from 'react'
import {
  ArrowRight,
  Boxes,
  Coins,
  Cpu,
  FolderPlus,
  History,
  MessageSquarePlus,
  Moon,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Zap
} from 'lucide-react'
import { useApp } from '../store/useApp'
import { formatCost, formatTokens, pathKey, shortPath, timeAgo, cn } from '../lib/utils'

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

/** 近 N 天 token 曲线：用 SVG 绘制，避免引入图表库。 */
function UsageChart({ points }: { points: { date: string; tokens: number }[] }): React.JSX.Element {
  const width = 640
  const height = 150
  const padX = 6
  const padY = 12
  const max = Math.max(1, ...points.map((p) => p.tokens))
  const step = points.length > 1 ? (width - padX * 2) / (points.length - 1) : 0
  const y = (value: number): number => height - padY - (value / max) * (height - padY * 2)
  const coords = points.map((point, index) => [padX + index * step, y(point.tokens)] as const)
  const line = coords.map(([x, py], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${py.toFixed(1)}`).join(' ')
  const area = `${line} L${(padX + (points.length - 1) * step).toFixed(1)},${height - padY} L${padX},${height - padY} Z`

  return (
    <svg className="usage-chart" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id="usage-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75, 1].map((ratio) => (
        <line
          key={ratio}
          className="grid-line"
          x1={padX}
          x2={width - padX}
          y1={height - padY - ratio * (height - padY * 2)}
          y2={height - padY - ratio * (height - padY * 2)}
        />
      ))}
      {points.length > 1 && <path className="area" d={area} />}
      {points.length > 1 && <path className="line" d={line} />}
      {coords.length > 0 && (
        <circle cx={coords[coords.length - 1][0]} cy={coords[coords.length - 1][1]} r={2.6} fill="var(--accent)" />
      )}
    </svg>
  )
}

function levelOf(value: number, max: number): string {
  if (value <= 0) return ''
  const ratio = value / Math.max(1, max)
  if (ratio > 0.75) return 'l4'
  if (ratio > 0.5) return 'l3'
  if (ratio > 0.22) return 'l2'
  return 'l1'
}

export function HomePage(): React.JSX.Element {
  const projects = useApp((s) => s.projects)
  // 已归档项目不参与首页的“最近项目”
  const activeProjects = projects.filter((p) => !p.archived)
  const sessions = useApp((s) => s.sessions)
  const usage = useApp((s) => s.usage)
  const piInfo = useApp((s) => s.piInfo)
  const providers = useApp((s) => s.providers)
  const skills = useApp((s) => s.skills)
  const mcp = useApp((s) => s.mcp)
  const newChat = useApp((s) => s.newChat)
  const addProject = useApp((s) => s.addProject)
  const openProject = useApp((s) => s.openProject)
  const selectSession = useApp((s) => s.selectSession)
  const navigate = useApp((s) => s.navigate)
  const setCommandOpen = useApp((s) => s.setCommandOpen)
  const toggleTheme = useApp((s) => s.toggleTheme)
  const toggleBottom = useApp((s) => s.toggleBottomPanel)
  const theme = useApp((s) => s.settings.theme)
  const [range, setRange] = useState<30 | 90>(30)

  const points = useMemo(() => {
    const all = usage?.points ?? []
    return range === 30 ? all.slice(-30) : all
  }, [usage?.points, range])

  const heat = useMemo(() => {
    const all = usage?.points ?? []
    const cells = all.slice(-90)
    const max = Math.max(1, ...cells.map((c) => c.tokens))
    return cells.map((cell) => ({ ...cell, level: levelOf(cell.tokens, max) }))
  }, [usage?.points])

  const activeModel = providers.flatMap((p) => p.models).find((m) => m.id) ?? undefined

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="home-hero">
          <div className="hero-avatar">π</div>
          <div className="hero-main">
            <h1 className="hero-title">{greeting()}</h1>
            <div className="hero-sub">
              <span>{piInfo?.reachable ? `Pi ${piInfo.version} 已就绪` : '未检测到 pi 命令'}</span>
              <span style={{ color: 'var(--border-strong)' }}>·</span>
              <span className="mono" style={{ fontSize: 11 }}>
                {piInfo?.configDir || '~/.pi/agent'}
              </span>
              <button className="hero-edit" title="打开设置" onClick={() => navigate('settings')}>
                <SlidersHorizontal size={12} />
              </button>
            </div>
            <div className="hero-actions">
              <button className="btn primary" onClick={() => void newChat()}>
                <MessageSquarePlus size={14} /> 新建对话
              </button>
              <button className="btn outline" onClick={() => void addProject()}>
                <FolderPlus size={14} /> 添加项目
              </button>
              <button className="btn ghost" onClick={() => setCommandOpen(true)}>
                <Search size={14} /> 命令面板 <span className="kbd" style={{ marginLeft: 4 }}>Ctrl K</span>
              </button>
              <button className="btn ghost" onClick={() => void toggleTheme()}>
                {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                切换主题
              </button>
            </div>
          </div>
        </div>

        <div className="section-title">
          <Sparkles size={13} style={{ color: 'var(--accent)' }} /> 最近项目
          <span className="count">{activeProjects.length}</span>
          <div className="actions">
            <button className="btn ghost sm" onClick={() => navigate('history')}>
              全部会话 <ArrowRight size={11} />
            </button>
          </div>
        </div>
        <div className="recent-grid">
          {activeProjects.slice(0, 6).map((project) => {
            const projectSessions = sessions.filter((s) => pathKey(s.cwd) === pathKey(project.path))
            const last = projectSessions[0]
            return (
              <button key={project.id} className="project-card" onClick={() => void openProject(project)}>
                <span className="pc-head">
                  <span style={{ color: 'var(--accent)', display: 'grid', placeItems: 'center' }}>
                    <Boxes size={14} />
                  </span>
                  <span className="ellipsis">{project.name}</span>
                </span>
                <span className="pc-path" title={project.path}>
                  {shortPath(project.path, 42)}
                </span>
                <span className="pc-tags">
                  <span className="chip">会话 {projectSessions.length}</span>
                  {last?.model && <span className="chip">{last.model}</span>}
                </span>
                <span className="pc-foot">
                  <History size={11} />
                  {last ? timeAgo(last.updatedAt) : '还没有会话'}
                  <span className="time">{formatCost(projectSessions.reduce((sum, s) => sum + s.cost, 0))}</span>
                </span>
              </button>
            )
          })}
          {activeProjects.length === 0 && (
            <button className="project-card" onClick={() => void addProject()}>
              <span className="pc-head">
                <FolderPlus size={14} /> 添加第一个项目
              </span>
              <span className="pc-path">选择一个代码目录，Pi 会以它为工作目录启动会话</span>
            </button>
          )}
        </div>

        <div className="section-title" style={{ marginTop: 26 }}>
          <Zap size={13} style={{ color: 'var(--accent)' }} /> 用量
          <span className="count">近 {range} 天</span>
          <div className="actions">
            <div className="seg">
              <button className={cn(range === 30 && 'on')} onClick={() => setRange(30)}>
                30 天
              </button>
              <button className={cn(range === 90 && 'on')} onClick={() => setRange(90)}>
                90 天
              </button>
            </div>
          </div>
        </div>
        <div className="usage-card">
          <div className="usage-head">
            每日 Tokens
            <span className="sub">来自 ~/.pi/agent/sessions 的会话统计</span>
            <div className="usage-legend">
              <span className="lg">
                <span className="sw" /> Tokens
              </span>
            </div>
          </div>
          <div className="usage-stats">
            <div className="usage-stat">
              <div className="v">{formatTokens(points.reduce((sum, p) => sum + p.tokens, 0))}</div>
              <div className="k">
                <Cpu size={11} /> 区间 Tokens
              </div>
            </div>
            <div className="usage-stat">
              <div className="v">{formatCost(points.reduce((sum, p) => sum + p.cost, 0))}</div>
              <div className="k">
                <Coins size={11} /> 区间费用
              </div>
            </div>
            <div className="usage-stat">
              <div className="v">{formatTokens(usage?.peak ?? 0)}</div>
              <div className="k">单日峰值</div>
            </div>
            <div className="usage-stat">
              <div className="v">{formatTokens(usage?.last7Days ?? 0)}</div>
              <div className="k">近 7 天</div>
            </div>
          </div>
          <UsageChart points={points} />
          <div className="heatmap">
            {heat.map((cell) => (
              <div key={cell.date} className={cn('heat-cell', cell.level)} title={`${cell.date} · ${formatTokens(cell.tokens)} tokens`} />
            ))}
          </div>
          <div className="heat-foot">
            少
            <span className="heat-cell" style={{ width: 9, height: 9 }} />
            <span className="heat-cell l1" style={{ width: 9, height: 9 }} />
            <span className="heat-cell l2" style={{ width: 9, height: 9 }} />
            <span className="heat-cell l3" style={{ width: 9, height: 9 }} />
            <span className="heat-cell l4" style={{ width: 9, height: 9 }} />
            多
          </div>
        </div>

        <div className="section-title" style={{ marginTop: 26 }}>
          <Sparkles size={13} style={{ color: 'var(--accent)' }} /> 快捷入口
        </div>
        <div className="quick-grid">
          <button className="quick-card" onClick={() => void newChat()}>
            <span className="quick-ico">
              <MessageSquarePlus size={15} />
            </span>
            <span>
              <div className="q-title">继续最近的工作</div>
              <div className="q-desc">{sessions[0] ? `最近：${sessions[0].title || '未命名会话'}` : '还没有历史会话'}</div>
            </span>
          </button>
          <button className="quick-card" onClick={() => navigate('capabilities')}>
            <span className="quick-ico">
              <Boxes size={15} />
            </span>
            <span>
              <div className="q-title">能力中心</div>
              <div className="q-desc">
                {skills.length} 个技能 · {mcp.length} 个 MCP 服务
              </div>
            </span>
          </button>
          <button className="quick-card" onClick={() => navigate('models')}>
            <span className="quick-ico">
              <SlidersHorizontal size={15} />
            </span>
            <span>
              <div className="q-title">模型配置</div>
              <div className="q-desc">
                {providers.length} 个 Provider · {activeModel ? '新建对话沿用上次模型' : '尚未配置模型'}
              </div>
            </span>
          </button>
          <button
            className="quick-card"
            onClick={() => {
              navigate('history')
            }}
          >
            <span className="quick-ico">
              <History size={15} />
            </span>
            <span>
              <div className="q-title">会话历史与回溯</div>
              <div className="q-desc">共 {sessions.length} 个会话，可恢复到任意一次对话</div>
            </span>
          </button>
          <button
            className="quick-card"
            onClick={() => {
              navigate('workbench')
              toggleBottom(true)
            }}
          >
            <span className="quick-ico">
              <Terminal size={15} />
            </span>
            <span>
              <div className="q-title">打开终端</div>
              <div className="q-desc">在项目目录里执行命令，Ctrl+J 呼出</div>
            </span>
          </button>
          <button className="quick-card" onClick={() => navigate('settings')}>
            <span className="quick-ico">
              <SlidersHorizontal size={15} />
            </span>
            <span>
              <div className="q-title">设置</div>
              <div className="q-desc">主题、发送键、pi 命令路径与许可证说明</div>
            </span>
          </button>
        </div>

        {sessions.length > 0 && (
          <>
            <div className="section-title" style={{ marginTop: 26 }}>
              <History size={13} style={{ color: 'var(--accent)' }} /> 最近会话
            </div>
            <div className="recent-grid">
              {sessions.slice(0, 3).map((session) => (
                <button key={session.file} className="project-card" onClick={() => void selectSession(session)}>
                  <span className="pc-head">
                    <MessageSquarePlus size={13} /> <span className="ellipsis">{session.title || '未命名会话'}</span>
                  </span>
                  <span className="pc-path">{shortPath(session.cwd, 42)}</span>
                  <span className="pc-foot">
                    {timeAgo(session.updatedAt)}
                    <span className="time">{formatCost(session.cost)}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
