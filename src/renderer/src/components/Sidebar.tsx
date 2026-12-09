import { useEffect, useMemo, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Puzzle,
  Search,
  Server,
  Sparkles,
  Trash2,
  Wrench
} from 'lucide-react'
import type { Project, SessionSummary } from '@shared/types'
import { useApp } from '../store/useApp'
import { openContextMenu } from '../store/contextMenu'
import { cn, pathKey, timeAgo } from '../lib/utils'
import { Explorer } from './Explorer'
import { PiMark } from './Logo'
import { Switch } from './Switch'
import { ConfirmDialog } from './ConfirmDialog'
import { RenameDialog } from './RenameDialog'
import { SessionToolsPopover } from './SessionToolsPopover'
import { archiveConfirm, projectConfirm, sessionConfirm, type ConfirmSpec } from '../lib/confirmSpecs'

interface CapabilityItem {
  key: string
  name: string
  scope: 'user' | 'project'
  enabled: boolean
}

interface CapabilityGroupProps {
  icon: React.ReactNode
  title: string
  master: boolean
  open: boolean
  items: CapabilityItem[]
  empty: string
  onToggleOpen: () => void
  onToggleMaster: (next: boolean) => void
  onToggleItem: (item: CapabilityItem, next: boolean) => void
}

function CapabilityGroup({
  icon,
  title,
  master,
  open,
  items,
  empty,
  onToggleOpen,
  onToggleMaster,
  onToggleItem
}: CapabilityGroupProps): React.JSX.Element {
  return (
    <div className={cn('cap-group', !master && 'muted')}>
      <div className="cap-group-head">
        <button className="cap-group-btn" onClick={onToggleOpen} aria-expanded={open} title={`${title}（点击展开/收起）`}>
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className="cap-group-ico">{icon}</span>
          <span className="cap-group-label">{title}</span>
          <span className="cap-group-count">{items.length}</span>
        </button>
        <Switch
          size="sm"
          checked={master}
          onChange={onToggleMaster}
          label={`${title}总开关`}
          title={master ? `关闭${title}分类总开关` : `打开${title}分类总开关`}
        />
      </div>
      {!master && <div className="cap-hint">分类已关闭，子开关保留原状态但暂不可操作</div>}
      {open &&
        (items.length > 0 ? (
          <div className="cap-items">
            {items.map((item) => (
              <div className="cap-item" key={item.key}>
                <span className="cap-item-name" title={item.key}>
                  {item.name}
                </span>
                {item.scope === 'project' && <span className="cap-item-scope">项目</span>}
                <Switch
                  size="sm"
                  checked={item.enabled}
                  disabled={!master}
                  label={`${item.name} 开关`}
                  title={
                    master
                      ? item.enabled
                        ? '点击停用'
                        : '点击启用'
                      : `${title}分类总开关已关闭，子开关暂不可操作`
                  }
                  onChange={(next) => onToggleItem(item, next)}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="cap-empty">{empty}</div>
        ))}
    </div>
  )
}

export function Sidebar(): React.JSX.Element {
  const appVersion = useApp((s) => s.bootstrap?.appVersion ?? '')
  const projects = useApp((s) => s.projects)
  const sessions = useApp((s) => s.sessions)
  const activeProjectId = useApp((s) => s.activeProjectId)
  const activePaneId = useApp((s) => s.activePaneId)
  const panes = useApp((s) => s.panes)
  const setActiveProject = useApp((s) => s.setActiveProject)
  const selectSession = useApp((s) => s.selectSession)
  const newChat = useApp((s) => s.newChat)
  const addProject = useApp((s) => s.addProject)
  const archiveProject = useApp((s) => s.archiveProject)
  const deleteProject = useApp((s) => s.deleteProject)
  const deleteSession = useApp((s) => s.deleteSession)
  const renameProject = useApp((s) => s.renameProject)
  const renameSession = useApp((s) => s.renameSession)
  const navigate = useApp((s) => s.navigate)
  const setCommandOpen = useApp((s) => s.setCommandOpen)
  const piInfo = useApp((s) => s.piInfo)
  const skills = useApp((s) => s.skills)
  const plugins = useApp((s) => s.plugins)
  const mcp = useApp((s) => s.mcp)
  const settings = useApp((s) => s.settings)
  const setCapabilityEnabled = useApp((s) => s.setCapabilityEnabled)
  const setCapabilityGroup = useApp((s) => s.setCapabilityGroup)
  const toast = useApp((s) => s.toast)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({})
  const [menuFor, setMenuFor] = useState<string | null>(null)
  /** 重命名弹窗：项目只改显示名，会话写入 session_info */
  const [renaming, setRenaming] = useState<
    { kind: 'project'; project: Project } | { kind: 'session'; session: SessionSummary } | null
  >(null)
  /** 会话工具面板：贴在对应会话行旁；anchor 是触发按钮的位置 */
  const [toolMenu, setToolMenu] = useState<{ session: SessionSummary; anchor: DOMRect } | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [capOpen, setCapOpen] = useState(false)
  const [pending, setPending] = useState<
    | { kind: 'project'; project: Project; count: number }
    | { kind: 'session'; session: SessionSummary }
    | { kind: 'archive'; project: Project; count: number }
    | null
  >(null)
  const [step, setStep] = useState<1 | 2>(1)
  const [capGroups, setCapGroups] = useState<Record<'skills' | 'plugins' | 'mcp', boolean>>({
    skills: true,
    plugins: true,
    mcp: true
  })

  const visibleProjects = projects.filter((p) => !p.archived)
  const archivedProjects = projects.filter((p) => p.archived)
  const activeProject = visibleProjects.find((p) => p.id === activeProjectId) ?? visibleProjects[0]

  const byProject = useMemo(() => {
    const map = new Map<string, typeof sessions>()
    for (const session of sessions) {
      const key = pathKey(session.cwd)
      const list = map.get(key) ?? []
      list.push(session)
      map.set(key, list)
    }
    return map
  }, [sessions])

  const runningCount = (cwd: string): number => {
    const key = pathKey(cwd)
    return panes.filter((p) => pathKey(p.projectPath) === key && (p.streaming || p.status === 'thinking')).length
  }

  /** 点击项目行以外的地方时收起项目菜单 */
  useEffect(() => {
    if (!menuFor) return
    const onDown = (event: MouseEvent): void => {
      if (!(event.target as HTMLElement).closest('.project-menu-wrap')) setMenuFor(null)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [menuFor])

  /** 会话被删除（或列表刷新）后，收起已经失效的工具面板 */
  useEffect(() => {
    if (!toolMenu) return
    if (!sessions.some((session) => session.file === toolMenu.session.file)) setToolMenu(null)
  }, [sessions, toolMenu])

  const openDialog = (next: NonNullable<typeof pending>): void => {
    setPending(next)
    setStep(1)
  }

  const closeDialog = (): void => {
    setPending(null)
    setStep(1)
  }

  const confirmAction = async (): Promise<void> => {
    if (!pending) return
    // 只有删除项目需要二次确认（它删的是关联 + 该项目全部会话记录，不动文件夹）；归档与单会话删除一次确认即可
    if (pending.kind === 'project' && step === 1) {
      setStep(2)
      return
    }
    const target = pending
    closeDialog()
    if (target.kind === 'project') await deleteProject(target.project.id)
    else if (target.kind === 'session') await deleteSession(target.session)
    else await archiveProject(target.project.id, true)
  }

  const countSessions = (project: Project): number => (byProject.get(pathKey(project.path)) ?? []).length

  /** 右键菜单里的复制项统一走主进程剪贴板，避免 Web Clipboard 权限问题 */
  const copyPath = (text: string, label: string): void => {
    void window.piStudio.clipboard.write(text)
    toast('success', `已复制${label}`)
  }

  const dialog = ((): ConfirmSpec | null => {
    if (!pending) return null
    if (pending.kind === 'session') return sessionConfirm(pending.session)
    if (pending.kind === 'archive') return archiveConfirm(pending.project, pending.count)
    return projectConfirm(pending.project, pending.count, step)
  })()

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <div className="brand-mark">
            <PiMark size={14} />
          </div>
          <span className="brand-name">Pi Studio</span>
          <span className="brand-version">{appVersion}</span>
        </div>
        <div className="sidebar-head-actions">
          <button className="icon-button tiny" title="搜索对话与命令 (Ctrl+K)" onClick={() => setCommandOpen(true)}>
            <Search size={14} />
          </button>
        </div>
      </div>

      <div className="sidebar-scroll">
        <button className="new-chat-btn" onClick={() => void newChat(activeProject?.path)}>
          <span className="plus-box">
            <Plus size={13} />
          </span>
          新建对话
        </button>

        <button
          className={cn('side-row cap-row', capOpen && 'open')}
          onClick={() => setCapOpen((open) => !open)}
          aria-expanded={capOpen}
          title="技能与插件：展开后可分类查看并单独开关"
        >
          <Puzzle size={15} />
          技能与插件
          <span className="row-badge">{skills.length + plugins.length + mcp.length}</span>
          <span className="cap-caret">{capOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
        </button>

        {capOpen && (
          <div className="cap-tree">
            <CapabilityGroup
              icon={<Sparkles size={11} />}
              title="技能"
              master={settings.enableSkills}
              open={capGroups.skills}
              items={skills.map((skill) => ({
                key: skill.dir,
                name: skill.name,
                scope: skill.scope,
                enabled: skill.enabled
              }))}
              empty="未发现技能"
              onToggleOpen={() => setCapGroups((groups) => ({ ...groups, skills: !groups.skills }))}
              onToggleMaster={(next) => void setCapabilityGroup('skills', next)}
              onToggleItem={(item, next) =>
                void setCapabilityEnabled({ kind: 'skill', id: item.key, scope: item.scope, enabled: next })
              }
            />
            <CapabilityGroup
              icon={<Puzzle size={11} />}
              title="插件"
              master={settings.enablePlugins}
              open={capGroups.plugins}
              items={plugins.map((plugin) => ({
                key: plugin.path,
                name: plugin.name,
                scope: plugin.scope,
                enabled: plugin.enabled
              }))}
              empty="未发现插件"
              onToggleOpen={() => setCapGroups((groups) => ({ ...groups, plugins: !groups.plugins }))}
              onToggleMaster={(next) => void setCapabilityGroup('plugins', next)}
              onToggleItem={(item, next) =>
                void setCapabilityEnabled({ kind: 'plugin', id: item.key, scope: item.scope, enabled: next })
              }
            />
            <CapabilityGroup
              icon={<Server size={11} />}
              title="MCP"
              master={settings.enableMcp}
              open={capGroups.mcp}
              items={mcp.map((server) => ({
                key: server.name,
                name: server.name,
                scope: server.scope,
                enabled: server.enabled
              }))}
              empty="未配置 MCP 服务"
              onToggleOpen={() => setCapGroups((groups) => ({ ...groups, mcp: !groups.mcp }))}
              onToggleMaster={(next) => void setCapabilityGroup('mcp', next)}
              onToggleItem={(item, next) =>
                void setCapabilityEnabled({ kind: 'mcp', id: item.key, scope: item.scope, enabled: next })
              }
            />
            <button className="cap-link" onClick={() => navigate('capabilities')}>
              <ExternalLink size={11} />
              打开能力中心
            </button>
          </div>
        )}

        <div className="side-section">
          <div className="side-section-head">
            项目与对话
            <div className="section-actions">
              <button className="icon-button tiny" title="添加项目" onClick={() => void addProject()}>
                <Plus size={12} />
              </button>
            </div>
          </div>

          {visibleProjects.length === 0 && (
            <div className="side-empty">
              还没有项目
              <button className="btn sm" onClick={() => void addProject()}>
                打开文件夹
              </button>
            </div>
          )}

          {visibleProjects.map((project) => {
            const isActive = project.id === activeProject?.id
            const isCollapsed = collapsed[project.id] ?? false
            const list = (byProject.get(pathKey(project.path)) ?? []).slice().sort((a, b) => b.updatedAt - a.updatedAt)
            const showAll = expandedSessions[project.id] ?? false
            const visible = showAll ? list : list.slice(0, 5)
            const running = runningCount(project.path)
            return (
              <div key={project.id} className="project-block">
                <div
                  className={cn('project-row', isActive && 'active')}
                  onContextMenu={(event) => {
                    const count = countSessions(project)
                    openContextMenu(
                      event,
                      [
                        {
                          key: 'new-chat',
                          label: '在此项目新建对话',
                          icon: <Plus size={13} />,
                          onSelect: () => void newChat(project.path)
                        },
                        { key: 'sep-1', separator: true },
                        {
                          key: 'rename',
                          label: '重命名项目…',
                          icon: <Pencil size={13} />,
                          onSelect: () => setRenaming({ kind: 'project', project })
                        },
                        {
                          key: 'open-folder',
                          label: '在文件管理器中打开',
                          icon: <FolderOpen size={13} />,
                          onSelect: () => void window.piStudio.app.openPath(project.path)
                        },
                        {
                          key: 'copy-path',
                          label: '复制项目路径',
                          icon: <Copy size={13} />,
                          onSelect: () => copyPath(project.path, '项目路径')
                        },
                        { key: 'sep-2', separator: true },
                        {
                          key: 'archive',
                          label: '归档项目',
                          icon: <Archive size={13} />,
                          onSelect: () => openDialog({ kind: 'archive', project, count })
                        },
                        {
                          key: 'delete',
                          label: '删除项目…',
                          icon: <Trash2 size={13} />,
                          danger: true,
                          onSelect: () => openDialog({ kind: 'project', project, count })
                        }
                      ],
                      project.name
                    )
                  }}
                >
                  <button
                    className="project-chevron"
                    onClick={() => setCollapsed((c) => ({ ...c, [project.id]: !isCollapsed }))}
                    aria-label={isCollapsed ? '展开' : '收起'}
                  >
                    {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  </button>
                  <button
                    className="project-main"
                    onClick={() => {
                      void setActiveProject(project.id)
                      if (isCollapsed) setCollapsed((c) => ({ ...c, [project.id]: false }))
                    }}
                    title={project.path}
                  >
                    <span className="project-ico">{isActive ? <FolderOpen size={14} /> : <Folder size={14} />}</span>
                    <span className="project-name">{project.name}</span>
                    {running > 0 && <span className="project-count">{running}</span>}
                  </button>
                  <div className="project-menu-wrap">
                    <button
                      className={cn('project-menu', menuFor === project.id && 'open')}
                      title="项目操作"
                      aria-haspopup="menu"
                      aria-expanded={menuFor === project.id}
                      onClick={(event) => {
                        event.stopPropagation()
                        setMenuFor(menuFor === project.id ? null : project.id)
                      }}
                    >
                      <MoreHorizontal size={13} />
                    </button>
                    {menuFor === project.id && (
                      <div className="menu-dropdown project-menu-pop" role="menu">
                        <button
                          className="menu-entry"
                          role="menuitem"
                          onClick={() => {
                            setMenuFor(null)
                            setRenaming({ kind: 'project', project })
                          }}
                        >
                          <Pencil size={13} />
                          重命名项目…
                        </button>
                        <div className="menu-sep" />
                        <button
                          className="menu-entry"
                          role="menuitem"
                          onClick={() => {
                            setMenuFor(null)
                            openDialog({ kind: 'archive', project, count: countSessions(project) })
                          }}
                        >
                          <Archive size={13} />
                          归档项目
                        </button>
                        <div className="menu-sep" />
                        <button
                          className="menu-entry danger"
                          role="menuitem"
                          onClick={() => {
                            setMenuFor(null)
                            openDialog({ kind: 'project', project, count: countSessions(project) })
                          }}
                        >
                          <Trash2 size={13} />
                          删除项目…
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="session-list">
                    {visible.map((session) => {
                      const live = panes.find((p) => p.sessionFile === session.file)
                      const active = live?.id === activePaneId
                      const stale = Date.now() - session.updatedAt > 30 * 24 * 3600 * 1000
                      const toolProfile = settings.sessionTools?.[pathKey(session.file)]
                      return (
                        <div
                          key={session.file}
                          className={cn('session-row', active && 'active', live?.streaming && 'running')}
                          title={`${session.title}\n${session.cwd}`}
                          role="button"
                          tabIndex={0}
                          onClick={() => void selectSession(session)}
                          onContextMenu={(event) => {
                            const anchor = new DOMRect(event.clientX, event.clientY, 0, 0)
                            const configured = Boolean(toolProfile?.enabled)
                            openContextMenu(
                              event,
                              [
                                {
                                  key: 'rename',
                                  label: '重命名会话…',
                                  icon: <Pencil size={13} />,
                                  onSelect: () => setRenaming({ kind: 'session', session })
                                },
                                {
                                  key: 'tools',
                                  label: '会话工具…',
                                  icon: <Wrench size={13} />,
                                  hint: configured ? `${toolProfile?.tools.length ?? 0} 个` : '跟随默认',
                                  onSelect: () => setToolMenu({ session, anchor })
                                },
                                { key: 'sep-1', separator: true },
                                {
                                  key: 'copy-path',
                                  label: '复制会话文件路径',
                                  icon: <Copy size={13} />,
                                  onSelect: () => copyPath(session.file, '会话路径')
                                },
                                {
                                  key: 'show-item',
                                  label: '在文件夹中显示',
                                  icon: <FolderOpen size={13} />,
                                  onSelect: () => void window.piStudio.app.showItemInFolder(session.file)
                                },
                                { key: 'sep-2', separator: true },
                                {
                                  key: 'delete',
                                  label: '删除会话…',
                                  icon: <Trash2 size={13} />,
                                  danger: true,
                                  onSelect: () => openDialog({ kind: 'session', session })
                                }
                              ],
                              session.title
                            )
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              void selectSession(session)
                            }
                          }}
                        >
                          <span className="session-dot" />
                          <span className="session-title">{session.title}</span>
                          {live?.streaming ? (
                            <span className="session-chip chip-wait">运行中</span>
                          ) : live ? (
                            <span className="session-chip chip-review">已打开</span>
                          ) : stale ? (
                            <span className="session-chip chip-done">历史</span>
                          ) : null}
                          {!live && <span className="session-time">{timeAgo(session.updatedAt)}</span>}
                          <button
                            className="session-rename"
                            title="重命名会话…"
                            aria-label={`重命名会话 ${session.title}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              setRenaming({ kind: 'session', session })
                            }}
                          >
                            <Pencil size={11} />
                          </button>
                          <button
                            className={cn('session-tool', toolProfile?.enabled && 'on')}
                            title={
                              toolProfile?.enabled
                                ? `会话工具：${toolProfile.tools.length} 个自定义工具（重新加载后生效）`
                                : '会话工具：跟随全局默认'
                            }
                            aria-label={`配置会话 ${session.title} 的工具`}
                            onClick={(event) => {
                              event.stopPropagation()
                              const anchor = event.currentTarget.getBoundingClientRect()
                              setToolMenu((current) =>
                                current?.session.file === session.file ? null : { session, anchor }
                              )
                            }}
                          >
                            <Wrench size={11} />
                          </button>
                          <button
                            className="session-del"
                            title="删除会话…"
                            aria-label={`删除会话 ${session.title}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              openDialog({ kind: 'session', session })
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      )
                    })}
                    {list.length === 0 && (
                      <div className="session-empty">
                        <Sparkles size={12} />
                        暂无会话
                      </div>
                    )}
                    {list.length > 5 && (
                      <button
                        className="session-more"
                        onClick={() => setExpandedSessions((e) => ({ ...e, [project.id]: !showAll }))}
                      >
                        {showAll ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        {showAll ? '收起' : `展开 +${list.length - 5}`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}

          {archivedProjects.length > 0 && (
            <div className="archived-block">
              <button className="archived-toggle" onClick={() => setArchivedOpen((open) => !open)}>
                {archivedOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                已归档
                <span className="archived-count">{archivedProjects.length}</span>
              </button>
              {archivedOpen &&
                archivedProjects.map((project) => (
                  <div
                    key={project.id}
                    className="archived-row"
                    onContextMenu={(event) =>
                      openContextMenu(
                        event,
                        [
                          {
                            key: 'restore',
                            label: '恢复项目',
                            icon: <ArchiveRestore size={13} />,
                            onSelect: () => void archiveProject(project.id, false)
                          },
                          {
                            key: 'copy-path',
                            label: '复制项目路径',
                            icon: <Copy size={13} />,
                            onSelect: () => copyPath(project.path, '项目路径')
                          },
                          { key: 'sep', separator: true },
                          {
                            key: 'delete',
                            label: '删除项目…',
                            icon: <Trash2 size={13} />,
                            danger: true,
                            onSelect: () =>
                              openDialog({ kind: 'project', project, count: countSessions(project) })
                          }
                        ],
                        project.name
                      )
                    }
                  >
                    <Folder size={13} />
                    <span className="archived-name" title={project.path}>
                      {project.name}
                    </span>
                    <button
                      className="icon-button tiny"
                      title="恢复项目（不改变文件与会话）"
                      onClick={() => void archiveProject(project.id, false)}
                    >
                      <ArchiveRestore size={12} />
                    </button>
                    <button
                      className="icon-button tiny danger"
                      title="删除项目…"
                      onClick={() => openDialog({ kind: 'project', project, count: countSessions(project) })}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
            </div>
          )}
        </div>

        {activeProject && (
          <div className="side-section explorer-section">
            <Explorer root={activeProject.path} />
          </div>
        )}
      </div>

      <div className="sidebar-foot">
        <span>{sessions.length} 个会话</span>
        <span style={{ color: 'var(--border-strong)' }}>·</span>
        <span>
          {visibleProjects.length} 个项目
          {archivedProjects.length > 0 ? ` · ${archivedProjects.length} 已归档` : ''}
        </span>
        <span className="grow" />
        <span className="mono" title={piInfo?.version}>
          pi {piInfo?.reachable ? (piInfo.version || '').slice(0, 12) : '未连接'}
        </span>
      </div>

      {toolMenu && (
        <SessionToolsPopover
          session={toolMenu.session}
          anchor={toolMenu.anchor}
          onClose={() => setToolMenu(null)}
        />
      )}

      <ConfirmDialog
        open={pending !== null && dialog !== null}
        title={dialog?.title ?? ''}
        description={dialog?.description}
        details={dialog?.details}
        note={dialog?.note}
        confirmLabel={dialog?.confirmLabel}
        confirmIcon={dialog?.confirmIcon}
        tone={dialog?.tone ?? 'danger'}
        onCancel={closeDialog}
        onConfirm={() => {
          void confirmAction()
        }}
      />

      <RenameDialog
        open={renaming !== null}
        title={renaming?.kind === 'project' ? '重命名项目' : '重命名会话'}
        label={renaming?.kind === 'project' ? '项目名称' : '会话名称'}
        initial={renaming?.kind === 'project' ? renaming.project.name : (renaming?.session.title ?? '')}
        hint={
          renaming?.kind === 'project'
            ? '只修改 Pi Studio 里显示的项目名，不会重命名磁盘上的文件夹。'
            : '改名会写入会话文件，侧栏、标签页与会话历史都会同步。'
        }
        maxLength={renaming?.kind === 'project' ? 60 : 120}
        onCancel={() => setRenaming(null)}
        onSubmit={(name) => {
          const target = renaming
          setRenaming(null)
          if (!target) return
          if (target.kind === 'project') void renameProject(target.project.id, name)
          else void renameSession(target.session, name)
        }}
      />
    </aside>
  )
}
