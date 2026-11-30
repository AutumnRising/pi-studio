import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CircleAlert,
  FileText,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Wrench
} from 'lucide-react'
import type { ContextDocInfo, ContextDocsSnapshot, SystemPromptSnapshot } from '@shared/types'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'
import { captureSystemPrompt } from '../lib/systemPrompt'

type Section = 'system' | 'agents' | 'tools'

const SECTIONS: { key: Section; label: string; icon: React.ReactNode; hint: string }[] = [
  {
    key: 'system',
    label: '系统提示词',
    icon: <Sparkles size={13} />,
    hint: 'SYSTEM.md 会替换 pi 内置系统提示词；APPEND_SYSTEM.md 只追加内容。项目级文件优先于用户级。'
  },
  {
    key: 'agents',
    label: 'AGENTS.md',
    icon: <FileText size={13} />,
    hint: 'AGENTS.md 会按「全局 → 仓库根 → 项目目录」的顺序注入；上级目录的文件在本页只读。'
  },
  {
    key: 'tools',
    label: '工具提示词',
    icon: <Wrench size={13} />,
    hint: '工具描述由 pi 内置工具或插件注册时生成，只能查看；要补充规则请编辑 APPEND_SYSTEM.md。'
  }
]

function scopeLabel(scope: ContextDocInfo['scope']): string {
  if (scope === 'project') return '项目级'
  if (scope === 'ancestor') return '上级目录'
  return '用户级'
}

function formatTime(ts?: number): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}

export function ContextDocsPage(): React.JSX.Element {
  const projects = useApp((s) => s.projects)
  const activeProjectId = useApp((s) => s.activeProjectId)
  const panes = useApp((s) => s.panes)
  const activePaneId = useApp((s) => s.activePaneId)
  const navigate = useApp((s) => s.navigate)
  const toast = useApp((s) => s.toast)
  const activeProject = projects.find((project) => project.id === activeProjectId)
  const projectPath = activeProject?.path

  const [section, setSection] = useState<Section>('system')
  const [snapshot, setSnapshot] = useState<ContextDocsSnapshot | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)

  const [prompt, setPrompt] = useState<SystemPromptSnapshot | null>(null)
  const [promptError, setPromptError] = useState('')
  const [promptLoading, setPromptLoading] = useState(false)

  const pane = panes.find((item) => item.id === activePaneId) ?? panes[0]

  const loadDocs = useCallback(
    async (resetDrafts = false) => {
      setLoading(true)
      try {
        const next = await window.piStudio.context.list(projectPath)
        setSnapshot(next)
        setDrafts((prev) => {
          const map = resetDrafts ? {} : { ...prev }
          for (const doc of next.docs) {
            if (map[doc.path] === undefined) map[doc.path] = doc.content
          }
          return map
        })
      } catch (error) {
        toast('error', `读取提示词文件失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        setLoading(false)
      }
    },
    [projectPath, toast]
  )

  useEffect(() => {
    void loadDocs(true)
  }, [loadDocs])

  const docs = snapshot?.docs ?? []
  const list = useMemo(
    () =>
      docs.filter((doc) =>
        section === 'system' ? doc.kind === 'system' || doc.kind === 'append' : section === 'agents' ? doc.kind === 'agents' : false
      ),
    [docs, section]
  )

  useEffect(() => {
    if (section === 'tools') return
    if (list.length === 0) {
      setSelectedPath(null)
      return
    }
    if (!selectedPath || !list.some((doc) => doc.path === selectedPath)) {
      setSelectedPath((list.find((doc) => doc.active) ?? list[0]).path)
    }
  }, [list, section, selectedPath])

  const capture = useCallback(async () => {
    if (!pane) {
      setPrompt(null)
      setPromptError('还没有打开的对话，先在工作台新建一个会话再回来查看。')
      return
    }
    setPromptLoading(true)
    setPromptError('')
    try {
      const next = await captureSystemPrompt(pane.id, pane.sessionFile)
      setPrompt(next)
      if (!next) setPromptError('当前对话还没有产生系统提示词；先发送一条消息，再点「重新读取」。')
    } catch (error) {
      setPrompt(null)
      setPromptError(`读取失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPromptLoading(false)
    }
  }, [pane])

  useEffect(() => {
    void capture()
  }, [capture])

  const doc = list.find((item) => item.path === selectedPath) ?? null
  const draft = doc ? drafts[doc.path] ?? doc.content : ''
  const dirty = Boolean(doc && draft !== doc.content)

  const save = async (): Promise<void> => {
    if (!doc || !doc.editable || saving) return
    setSaving(true)
    try {
      const next = await window.piStudio.context.save({ path: doc.path, content: draft, projectPath })
      setSnapshot(next)
      setDrafts((prev) => ({
        ...prev,
        [doc.path]: next.docs.find((item) => item.path === doc.path)?.content ?? draft
      }))
      toast('success', `已保存 ${doc.label}`)
    } catch (error) {
      toast('error', `保存失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSaving(false)
    }
  }

  const discard = (): void => {
    if (!doc) return
    setDrafts((prev) => ({ ...prev, [doc.path]: doc.content }))
  }

  const dirtyCount = docs.filter((item) => (drafts[item.path] ?? item.content) !== item.content).length

  const refreshFromDisk = (): void => {
    if (dirtyCount > 0) {
      toast('warning', '有未保存修改，请先保存或还原，再重新读取')
      return
    }
    void loadDocs(true)
  }

  const sectionHint = SECTIONS.find((item) => item.key === section)?.hint ?? ''

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="cap-layout">
          <nav className="cap-nav">
            {SECTIONS.map((item) => (
              <button
                key={item.key}
                className={cn('cap-item', section === item.key && 'active')}
                onClick={() => setSection(item.key)}
              >
                {item.icon} {item.label}
              </button>
            ))}
            <div style={{ height: 1, background: 'var(--border)', margin: '8px 4px' }} />
            <button
              className="cap-item"
              onClick={() => void window.piStudio.app.showItemInFolder(snapshot?.agentDir ?? '')}
            >
              <FolderOpen size={13} /> 打开配置目录
            </button>
            <button className="cap-item" onClick={refreshFromDisk}>
              <RefreshCw size={13} /> 重新读取
            </button>
          </nav>

          <div>
            <div className="cap-head">
              <div>
                <h1>{SECTIONS.find((item) => item.key === section)?.label}</h1>
                <p>{sectionHint}</p>
              </div>
              <div className="cap-head-actions">
                <span className="tag gray" title={projectPath}>
                  {activeProject?.name ?? '未选择项目'}
                </span>
              </div>
            </div>

            {loading && docs.length === 0 && <div className="mc-card">正在读取提示词文件…</div>}

            {section === 'system' && (
              <div className="ctx-preview">
                <div className="ctx-preview-head">
                  <div>
                    <h3>当前对话的生效系统提示词</h3>
                    <p>
                      只读快照，来自 {pane ? `「${pane.title || '未命名对话'}」` : '当前对话'} 的系统消息；修改下方的文件后，
                      新对话或重新加载对话才会采用新内容。
                    </p>
                  </div>
                  <button className="btn outline sm" disabled={!pane || promptLoading} onClick={() => void capture()}>
                    <RefreshCw size={12} /> {promptLoading ? '读取中…' : '重新读取'}
                  </button>
                </div>
                {promptError && (
                  <div className="ctx-empty">
                    <CircleAlert size={14} />
                    <span>{promptError}</span>
                    {!pane && (
                      <button className="btn outline sm" onClick={() => navigate('workbench')}>
                        去工作台
                      </button>
                    )}
                  </div>
                )}
                {prompt && (
                  <>
                    <div className="ctx-preview-meta">
                      {prompt.sections.length} 个分段 · {prompt.tools.length} 个工具 · 捕获于 {formatTime(prompt.capturedAt)}
                    </div>
                    {prompt.sections.map((item, index) => (
                      <details className="ctx-sec" key={item.name} open={index === 0}>
                        <summary>
                          <span>{item.label}</span>
                          <span className="ctx-sec-meta">
                            {item.name} · {item.content.length} 字符
                          </span>
                        </summary>
                        <pre>{item.content}</pre>
                      </details>
                    ))}
                    {prompt.sections.length === 0 && <div className="ctx-empty">没有可显示的提示词分段。</div>}
                  </>
                )}
              </div>
            )}

            {section !== 'tools' && (
              <>
                <div className="ctx-doclist">
                  {list.map((item) => (
                    <button
                      key={item.path}
                      className={cn('ctx-docchip', item.path === selectedPath && 'active')}
                      onClick={() => setSelectedPath(item.path)}
                      title={item.path}
                    >
                      <span className="ctx-docchip-top">
                        <span className="ctx-docname">{item.label}</span>
                        {item.active && <span className="ctx-active-dot" title="当前已注入会话上下文" />}
                      </span>
                      <span className="ctx-docmeta">
                        {scopeLabel(item.scope)} · {item.exists ? `${item.bytes} B` : '未创建'}
                      </span>
                    </button>
                  ))}
                </div>

                {doc ? (
                  <div className="ctx-editor">
                    <div className="ctx-editor-head">
                      <div className="ctx-editor-title">
                        <span className="ctx-docname">{doc.label}</span>
                        <span className={cn('tag', doc.scope === 'project' ? 'violet' : 'gray')}>
                          {scopeLabel(doc.scope)}
                        </span>
                        {doc.active ? <span className="tag">已注入</span> : <span className="tag gray">未生效</span>}
                        {!doc.editable && <span className="tag gray">只读</span>}
                      </div>
                      <div className="ctx-editor-actions">
                        {doc.editable && (
                          <>
                            <button className="btn ghost sm" disabled={!dirty || saving} onClick={discard}>
                              <RotateCcw size={12} /> 还原
                            </button>
                            <button className="btn primary sm" disabled={!dirty || saving} onClick={() => void save()}>
                              <Save size={12} /> {saving ? '保存中…' : '保存'}
                            </button>
                          </>
                        )}
                        <button
                          className="icon-button tiny"
                          title="在文件管理器中显示"
                          onClick={() => void window.piStudio.app.showItemInFolder(doc.path)}
                        >
                          <FolderOpen size={12} />
                        </button>
                      </div>
                    </div>

                    <div className="ctx-path mono" title={doc.path}>
                      {doc.path}
                    </div>

                    {!doc.active && doc.exists && (
                      <div className="ctx-note warn">
                        <CircleAlert size={12} />
                        该文件当前不会生效
                        {doc.kind === 'system' || doc.kind === 'append'
                          ? '：项目级同名文件优先，或项目尚未被 pi 信任。'
                          : '：已被项目目录中的同名文件覆盖。'}
                      </div>
                    )}
                    {!doc.exists && (
                      <div className="ctx-note">
                        <CircleAlert size={12} />
                        文件尚未创建，输入内容后保存即可生成。
                      </div>
                    )}
                    {doc.scope === 'project' && doc.active && (doc.kind === 'system' || doc.kind === 'append') && (
                      <div className="ctx-note">
                        <CircleAlert size={12} />
                        项目级文件需要 pi 信任该项目后才会加载；否则会回退到用户级同名文件或内置提示词。
                      </div>
                    )}
                    {doc.kind === 'system' && doc.active && (
                      <div className="ctx-note warn">
                        <CircleAlert size={12} />
                        SYSTEM.md 会<strong> 完全替换 </strong>pi 内置系统提示词；只想追加规则请改用 APPEND_SYSTEM.md。
                      </div>
                    )}
                    {doc.kind === 'agents' && doc.scope === 'ancestor' && (
                      <div className="ctx-note">
                        <CircleAlert size={12} />
                        该文件位于项目上级目录，pi 仍会注入，但为避免误改项目外文件，本页只读。
                      </div>
                    )}

                    <textarea
                      className="ctx-textarea"
                      value={draft}
                      readOnly={!doc.editable}
                      spellCheck={false}
                      placeholder={
                        doc.editable
                          ? doc.kind === 'agents'
                            ? '# 项目约定\n\n- 使用中文回答\n- 修改前先阅读相关文件'
                            : doc.kind === 'append'
                              ? '这些内容会追加到系统提示词末尾…'
                              : '留空表示不让文件替换默认系统提示词；写入后请确认内容完整。'
                          : '只读文件'
                      }
                      onChange={(event) => {
                        const value = event.target.value
                        setDrafts((prev) => ({ ...prev, [doc.path]: value }))
                      }}
                      onKeyDown={(event) => {
                        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                          event.preventDefault()
                          void save()
                        }
                      }}
                    />

                    <div className="ctx-editor-foot">
                      <span>{draft.length} 字符</span>
                      <span className={cn(dirty && 'dirty')}>{dirty ? '有未保存修改' : '已与磁盘一致'}</span>
                      <span>修改于 {formatTime(doc.updatedAt)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="mc-card">
                    <h3>没有可编辑的文档</h3>
                    <p className="card-desc">先选择一个项目，pi 会从用户目录与项目目录中发现提示词文件。</p>
                  </div>
                )}
              </>
            )}

            {section === 'tools' && (
              <div className="ctx-preview">
                <div className="ctx-preview-head">
                  <div>
                    <h3>当前对话的工具提示词</h3>
                    <p>来自系统消息中的 toolsAdded / toolsRemoved 回放，只读；工具由 pi 内置能力或插件注册。</p>
                  </div>
                  <button className="btn outline sm" disabled={!pane || promptLoading} onClick={() => void capture()}>
                    <RefreshCw size={12} /> {promptLoading ? '读取中…' : '重新读取'}
                  </button>
                </div>
                {promptError && (
                  <div className="ctx-empty">
                    <CircleAlert size={14} />
                    <span>{promptError}</span>
                  </div>
                )}
                {!promptError && prompt && prompt.tools.length === 0 && (
                  <div className="ctx-empty">当前对话没有工具声明。</div>
                )}
                {prompt?.tools.map((tool) => (
                  <div className="ctx-tool" key={tool.name}>
                    <div className="ctx-tool-head">
                      <span className="ctx-tool-name mono">{tool.name}</span>
                      <span className="tag gray">只读</span>
                    </div>
                    <div className="ctx-tool-desc">{tool.description || '（无描述）'}</div>
                    {tool.parameters !== undefined && (
                      <details className="ctx-sec">
                        <summary>
                          <span>参数 Schema</span>
                          <span className="ctx-sec-meta">{tool.name}</span>
                        </summary>
                        <pre>{JSON.stringify(tool.parameters, null, 2)}</pre>
                      </details>
                    )}
                  </div>
                ))}
                {!promptError && !prompt && <div className="ctx-empty">正在等待当前对话的系统消息…</div>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
