import { useMemo, useState } from 'react'
import {
  Archive,
  ArrowUpRight,
  ChevronDown,
  Clock3,
  Coins,
  Copy,
  FolderOpen,
  GitBranch,
  MessageSquare,
  Pencil,
  Play,
  Search,
  Sparkles,
  Trash2,
  Waypoints
} from 'lucide-react'
import type { SessionSummary } from '@shared/types'
import { useApp } from '../store/useApp'
import { openContextMenu } from '../store/contextMenu'
import { cn, formatCost, formatTokens, pathKey, shortPath, timeAgo } from '../lib/utils'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { RenameDialog } from '../components/RenameDialog'
import { sessionConfirm, type ConfirmSpec } from '../lib/confirmSpecs'

type Range = 'all' | '7d' | '30d' | 'today'

const RANGES: { key: Range; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'today', label: '今天' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' }
]

function within(ts: number, range: Range): boolean {
  if (range === 'all') return true
  const now = Date.now()
  if (range === 'today') {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    return ts >= start.getTime()
  }
  const days = range === '7d' ? 7 : 30
  return now - ts <= days * 24 * 60 * 60 * 1000
}

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/u).filter(Boolean)
  return parts[parts.length - 1] ?? cwd
}

interface SessionGroup {
  key: string
  cwd: string
  name: string
  archived: boolean
  updatedAt: number
  sessions: SessionSummary[]
}

type Pending =
  | { kind: 'session'; session: SessionSummary }
  | { kind: 'workspace'; cwd: string; name: string; total: number; shown: number }

export function HistoryPage(): React.JSX.Element {
  const sessions = useApp((s) => s.sessions)
  const projects = useApp((s) => s.projects)
  const selectSession = useApp((s) => s.selectSession)
  const openProject = useApp((s) => s.openProject)
  const navigate = useApp((s) => s.navigate)
  const refreshSessions = useApp((s) => s.refreshSessions)
  const deleteSession = useApp((s) => s.deleteSession)
  const deleteWorkspace = useApp((s) => s.deleteWorkspace)
  const renameSession = useApp((s) => s.renameSession)
  const toast = useApp((s) => s.toast)
  const [query, setQuery] = useState('')
  const [range, setRange] = useState<Range>('all')
  const [projectFilter, setProjectFilter] = useState<string>('all')
  const [renaming, setRenaming] = useState<SessionSummary | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [pending, setPending] = useState<Pending | null>(null)
  const [step, setStep] = useState<1 | 2>(1)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sessions
      .filter((session) => within(session.updatedAt, range))
      .filter((session) => projectFilter === 'all' || pathKey(session.cwd) === pathKey(projectFilter))
      .filter((session) =>
        !q ? true : `${session.title} ${session.cwd} ${session.preview ?? ''}`.toLowerCase().includes(q)
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [sessions, query, range, projectFilter])

  /** 每个工作区的会话总数（不受搜索/时间筛选影响，用于删除确认文案） */
  const totalsByKey = useMemo(() => {
    const map = new Map<string, number>()
    for (const session of sessions) {
      const key = pathKey(session.cwd)
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return map
  }, [sessions])

  const groups = useMemo(() => {
    const map = new Map<string, SessionGroup>()
    for (const session of filtered) {
      const key = pathKey(session.cwd)
      const project = projects.find((item) => pathKey(item.path) === key)
      const group = map.get(key) ?? {
        key,
        cwd: session.cwd,
        name: project?.name || folderName(session.cwd),
        archived: Boolean(project?.archived),
        updatedAt: session.updatedAt,
        sessions: []
      }
      group.sessions.push(session)
      group.updatedAt = Math.max(group.updatedAt, session.updatedAt)
      map.set(key, group)
    }
    return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }, [filtered, projects])

  const totals = useMemo(
    () => ({
      tokens: filtered.reduce((sum, session) => sum + session.tokens, 0),
      cost: filtered.reduce((sum, session) => sum + session.cost, 0),
      messages: filtered.reduce((sum, session) => sum + session.messageCount, 0)
    }),
    [filtered]
  )

  const latest = filtered[0]

  const askSession = (session: SessionSummary): void => {
    setPending({ kind: 'session', session })
    setStep(1)
  }

  const askGroup = (group: SessionGroup): void => {
    setPending({
      kind: 'workspace',
      cwd: group.cwd,
      name: group.name,
      total: totalsByKey.get(group.key) ?? group.sessions.length,
      shown: group.sessions.length
    })
    setStep(1)
  }

  const closeDialog = (): void => {
    setPending(null)
    setStep(1)
  }

  const confirmDelete = (): void => {
    if (!pending) return
    // 删除单个会话一次确认即可；只有删除会话文件夹（工作区）才需要第二步确认
    if (pending.kind === 'workspace' && step === 1) {
      setStep(2)
      return
    }
    const target = pending
    closeDialog()
    if (target.kind === 'session') void deleteSession(target.session)
    else void deleteWorkspace(target.cwd, target.name)
  }

  // 删除确认对话框的内容随目标与步骤变化（单会话一次确认，文件夹两步确认）
  const dialog = ((): ConfirmSpec | null => {
    if (!pending) return null
    if (pending.kind === 'session') return sessionConfirm(pending.session)
    if (step === 1) {
      return {
        title: `删除会话文件夹「${pending.name}」？`,
        description:
          pending.total > pending.shown
            ? `该工作区共有 ${pending.total} 个会话记录，将全部移入系统回收站（当前筛选显示其中 ${pending.shown} 个）。`
            : `该工作区共有 ${pending.total} 个会话记录，将全部移入系统回收站。`,
        details: [
          { label: '工作区', value: pending.cwd },
          { label: '会话数', value: `${pending.total} 个` }
        ],
        note: '只删除会话记录，不会删除项目源码文件夹；该工作区已打开的对话会先被关闭。',
        confirmLabel: '继续'
      }
    }
    return {
      title: '二次确认：删除会话文件夹',
      description: `确认删除「${pending.name}」下的 ${pending.total} 个会话记录？`,
      details: [
        { label: '工作区', value: pending.cwd },
        { label: '会话数', value: `${pending.total} 个` }
      ],
      note: '记录会移入系统回收站；项目源码文件夹保持原样。',
      confirmLabel: `删除 ${pending.total} 个会话`,
      confirmIcon: <Trash2 size={12} />
    }
  })()

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="hist-tabs">
          <button className="hist-tab active">
            <MessageSquare size={12} /> 全部会话 <span className="count">{sessions.length}</span>
          </button>
          <button className="hist-tab" onClick={() => navigate('workbench')}>
            <Play size={12} /> 打开工作台
          </button>
          <button className="hist-tab" onClick={() => void refreshSessions()}>
            <Archive size={12} /> 刷新索引
          </button>
        </div>

        <div className="hist-toolbar">
          <label className="search-wide">
            <Search size={13} style={{ color: 'var(--text-faint)' }} />
            <input value={query} placeholder="搜索会话标题、路径或内容片段" onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div className="filter-chips">
            {RANGES.map((item) => (
              <button
                key={item.key}
                className={cn('filter-chip', range === item.key && 'active')}
                onClick={() => setRange(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="filter-chips" style={{ marginBottom: 14 }}>
          <button
            className={cn('filter-chip', projectFilter === 'all' && 'active')}
            onClick={() => setProjectFilter('all')}
          >
            所有项目
          </button>
          {projects.filter((project) => !project.archived).map((project) => (
            <button
              key={project.id}
              className={cn('filter-chip', projectFilter === project.path && 'active')}
              title={project.path}
              onClick={() => setProjectFilter(project.path)}
            >
              {project.name}
            </button>
          ))}
        </div>

        <div className="hist-layout">
          <div>
            {filtered.length === 0 && (
              <div className="rp-note" style={{ padding: 24, textAlign: 'center' }}>
                没有符合条件的会话。换个筛选条件，或到工作台新建一个对话。
              </div>
            )}
            {groups.map((group) => {
              const isCollapsed = Boolean(collapsed[group.key])
              return (
                <section className="hist-group" key={group.key}>
                  <header className="hist-group-head">
                    <button
                      className="hist-group-toggle"
                      aria-expanded={!isCollapsed}
                      title={isCollapsed ? '展开该工作区的会话' : '收起该工作区的会话'}
                      onClick={() => setCollapsed((state) => ({ ...state, [group.key]: !isCollapsed }))}
                    >
                      <ChevronDown size={13} className={cn('hist-caret', isCollapsed && 'closed')} />
                      <span className="hist-group-ico">
                        <FolderOpen size={13} />
                      </span>
                      <span className="hist-group-name">{group.name}</span>
                      <span className="chip">{group.sessions.length} 个会话</span>
                      {group.archived && <span className="chip gray">已归档</span>}
                      <span className="hist-group-path" title={group.cwd}>
                        {group.cwd}
                      </span>
                    </button>
                    <button
                      className="hist-group-del"
                      title={`删除「${group.name}」的全部会话记录`}
                      onClick={() => askGroup(group)}
                    >
                      <Trash2 size={12} /> 删除文件夹
                    </button>
                  </header>

                  {!isCollapsed && (
                    <div className="hist-group-body">
                      {group.sessions.map((session) => (
                        <div
                          key={session.file}
                          className="sess-card"
                          onContextMenu={(event) =>
                            openContextMenu(
                              event,
                              [
                                {
                                  key: 'open',
                                  label: '继续该会话',
                                  icon: <Play size={13} />,
                                  onSelect: () => void selectSession(session)
                                },
                                {
                                  key: 'rename',
                                  label: '重命名会话…',
                                  icon: <Pencil size={13} />,
                                  onSelect: () => setRenaming(session)
                                },
                                { key: 'sep-1', separator: true },
                                {
                                  key: 'show-item',
                                  label: '在文件管理器中显示',
                                  icon: <FolderOpen size={13} />,
                                  onSelect: () => void window.piStudio.app.showItemInFolder(session.file)
                                },
                                {
                                  key: 'copy-path',
                                  label: '复制会话路径',
                                  icon: <Copy size={13} />,
                                  onSelect: () => {
                                    void window.piStudio.clipboard.write(session.file)
                                    toast('success', '已复制会话文件路径')
                                  }
                                },
                                { key: 'sep-2', separator: true },
                                {
                                  key: 'delete',
                                  label: '删除会话记录',
                                  icon: <Trash2 size={13} />,
                                  danger: true,
                                  onSelect: () => askSession(session)
                                }
                              ],
                              session.title || '未命名会话'
                            )
                          }
                        >
                          <div className="sess-icon">
                            <GitBranch size={14} />
                          </div>
                          <div className="sess-main">
                            <div className="sess-title-row">
                              <span className="sess-title">{session.title || '未命名会话'}</span>
                              {session.model && <span className="chip">{session.model}</span>}
                            </div>
                            <div className="sess-meta">
                              <Clock3 size={10} /> {timeAgo(session.updatedAt)}
                              <span className="sep">·</span>
                              {session.messageCount} 条消息
                            </div>
                            {session.preview && (
                              <div className="sess-foot" style={{ color: 'var(--text-3)', fontSize: 10.5 }}>
                                {session.preview.slice(0, 140)}
                              </div>
                            )}
                            <div className="sess-foot">
                              <Sparkles size={10} /> {formatTokens(session.tokens)} tokens
                              <Coins size={10} /> {formatCost(session.cost)}
                              <span className="sess-actions">
                                <button className="icon-button" title="继续该会话" onClick={() => void selectSession(session)}>
                                  <Play size={12} />
                                </button>
                                <button
                                  className="icon-button"
                                  title="在文件管理器中显示"
                                  onClick={() => void window.piStudio.app.showItemInFolder(session.file)}
                                >
                                  <FolderOpen size={12} />
                                </button>
                                <button
                                  className="icon-button"
                                  title="复制会话路径"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(session.file)
                                    toast('success', '已复制会话文件路径')
                                  }}
                                >
                                  <Copy size={12} />
                                </button>
                                <button
                                  className="icon-button danger"
                                  title="删除会话记录"
                                  onClick={() => askSession(session)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )
            })}
          </div>

          <aside>
            <div className="travel-card">
              <div className="travel-ico">
                <Waypoints size={17} />
              </div>
              <div className="travel-title">Time Travel（时间回溯）</div>
              <div className="travel-desc">
                pi 的每个会话都以 JSONL 追加写入，包含每一次工具调用与结果。你可以回到任意一次对话继续，
                或从历史消息分叉出一条新的尝试路径。
              </div>
              <div className="travel-steps">
                <div className="travel-step">
                  <span className="d" /> 选中一个会话
                </div>
                <div className="travel-step">
                  <span className="d" /> 在工作台继续对话
                </div>
                <div className="travel-step">
                  <span className="d" /> 需要时压缩上下文
                </div>
              </div>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="kv">
                  <span className="k">会话数</span>
                  <span className="v">{filtered.length}</span>
                </div>
                <div className="kv">
                  <span className="k">Tokens</span>
                  <span className="v">{formatTokens(totals.tokens)}</span>
                </div>
                <div className="kv">
                  <span className="k">费用</span>
                  <span className="v">{formatCost(totals.cost)}</span>
                </div>
                <div className="kv">
                  <span className="k">消息</span>
                  <span className="v">{totals.messages}</span>
                </div>
              </div>
              {latest && (
                <button
                  className="btn primary sm"
                  style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
                  onClick={() => void selectSession(latest)}
                >
                  <Play size={12} /> 继续最近会话
                </button>
              )}
              {projects.find((project) => !project.archived) && (
                <button
                  className="btn ghost sm"
                  style={{ width: '100%', justifyContent: 'center', marginTop: 6 }}
                  onClick={() => void openProject(projects.find((project) => !project.archived)!)}
                >
                  <ArrowUpRight size={12} /> 打开 {projects.find((project) => !project.archived)!.name}
                </button>
              )}
            </div>
          </aside>
        </div>
      </div>

      <ConfirmDialog
        open={pending !== null && dialog !== null}
        title={dialog?.title ?? ''}
        description={dialog?.description}
        details={dialog?.details}
        note={dialog?.note}
        confirmLabel={dialog?.confirmLabel}
        confirmIcon={dialog?.confirmIcon}
        tone={pending?.kind === 'session' ? 'danger' : step === 1 ? 'default' : 'danger'}
        onCancel={closeDialog}
        onConfirm={confirmDelete}
      />

      <RenameDialog
        open={renaming !== null}
        title="重命名会话"
        label="会话名称"
        initial={renaming?.title ?? ''}
        hint="改名会写入会话文件，侧栏、标签页与会话历史都会同步。"
        maxLength={120}
        onCancel={() => setRenaming(null)}
        onSubmit={(name) => {
          const target = renaming
          setRenaming(null)
          if (target) void renameSession(target, name)
        }}
      />
    </div>
  )
}
