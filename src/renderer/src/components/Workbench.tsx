import { useMemo } from 'react'
import { ArrowRight, FolderPlus, GitBranch, MessageSquarePlus, Sparkles } from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn, timeAgo, shortPath, formatCost } from '../lib/utils'
import { ConversationPane } from './workbench/ConversationPane'
import { RightPanel } from './RightPanel'
import { BottomPanel } from './BottomPanel'

const CAPACITY: Record<string, number> = { single: 1, columns: 2, rows: 2, grid: 4 }

export function Workbench(): React.JSX.Element {
  const panes = useApp((s) => s.panes)
  const activePaneId = useApp((s) => s.activePaneId)
  const layout = useApp((s) => s.layout)
  const rightPanelOpen = useApp((s) => s.rightPanelOpen)
  const settings = useApp((s) => s.settings)
  const newChat = useApp((s) => s.newChat)
  const addProject = useApp((s) => s.addProject)
  const sessions = useApp((s) => s.sessions)
  const projects = useApp((s) => s.projects)
  const selectSession = useApp((s) => s.selectSession)
  const toggleTheme = useApp((s) => s.toggleTheme)

  const active = panes.find((p) => p.id === activePaneId)

  /** 优先展示当前激活的会话，保证在分屏容量内始终可见。 */
  const visible = useMemo(() => {
    const capacity = CAPACITY[layout] ?? 1
    if (panes.length <= capacity) return panes
    const ordered = active ? [active, ...panes.filter((p) => p.id !== active.id)] : panes
    return ordered.slice(0, capacity)
  }, [panes, layout, active])

  const recent = useMemo(() => sessions.slice(0, 3), [sessions])

  return (
    <div className="wb-row">
      <div className={cn('workbench', rightPanelOpen && 'right-open')}>
        {panes.length === 0 ? (
          <div className="wb-empty">
            <div className="wb-empty-logo">
              <Sparkles size={26} />
            </div>
            <h1>让 Pi 在你的项目里干活</h1>
            <p>
              Pi Studio 是 Pi 编码智能体的桌面工作台。新建对话后，Pi 会直接读写文件、执行命令、调用技能，
              每一步工具调用都会实时呈现在会话里。
            </p>
            <div className="wb-empty-actions">
              <button className="btn primary" onClick={() => void newChat()}>
                <MessageSquarePlus size={14} /> 新建对话
              </button>
              <button className="btn outline" onClick={() => void addProject()}>
                <FolderPlus size={14} /> 打开项目
              </button>
            </div>

            {projects.length > 0 && (
              <div style={{ color: 'var(--text-faint)', fontSize: 11, marginTop: 2 }}>
                pi 命令：<span className="mono">{settings.piCommand}</span>
                <span style={{ margin: '0 8px' }}>·</span>
                主题：
                <button className="link-btn" onClick={() => void toggleTheme()}>
                  切换到{settings.theme === 'dark' ? '浅色' : '深色'}
                </button>
              </div>
            )}

            {recent.length > 0 && (
              <div className="wb-empty-recent">
                {recent.map((session) => (
                  <button key={session.file} className="wb-recent" onClick={() => void selectSession(session)}>
                    <span className="name">
                      <GitBranch size={11} />
                      {session.title || '未命名会话'}
                    </span>
                    <span className="path" title={session.cwd}>
                      {shortPath(session.cwd, 28)}
                    </span>
                    <span className="meta">
                      {timeAgo(session.updatedAt)} · {session.messageCount} 条 · {formatCost(session.cost)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className={cn('wb-canvas', layout)}>
            {visible.map((pane) => (
              <ConversationPane key={pane.id} pane={pane} active={pane.id === activePaneId} />
            ))}
          </div>
        )}

        <BottomPanel pane={active} />
        {!rightPanelOpen && panes.length > 0 && (
          <div className="wb-hint">
            <ArrowRight size={11} /> 右侧可打开上下文、文件、变更与工具面板
          </div>
        )}
      </div>
      {rightPanelOpen && <RightPanel pane={active} />}
    </div>
  )
}
