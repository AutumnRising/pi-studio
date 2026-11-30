import { useMemo, useState } from 'react'
import {
  Boxes,
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  Package,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Wrench
} from 'lucide-react'
import type { CapabilityDeleteTarget } from '@shared/types'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'
import { Switch } from '../components/Switch'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { capabilityConfirm } from '../lib/confirmSpecs'

type Section = 'skills' | 'plugins' | 'mcp' | 'tools'

export function CapabilitiesPage(): React.JSX.Element {
  const skills = useApp((s) => s.skills)
  const plugins = useApp((s) => s.plugins)
  const mcp = useApp((s) => s.mcp)
  const tools = useApp((s) => s.tools)
  const settings = useApp((s) => s.settings)
  const piInfo = useApp((s) => s.piInfo)
  const refreshAll = useApp((s) => s.refreshAll)
  const setCapabilityEnabled = useApp((s) => s.setCapabilityEnabled)
  const setToolEnabled = useApp((s) => s.setToolEnabled)
  const deleteCapability = useApp((s) => s.deleteCapability)
  const setCapabilityGroup = useApp((s) => s.setCapabilityGroup)
  const activeProject = useApp((s) => s.projects.find((p) => p.id === s.activeProjectId))
  const navigate = useApp((s) => s.navigate)
  const toast = useApp((s) => s.toast)
  const [section, setSection] = useState<Section>('skills')
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'all' | 'user' | 'project'>('all')
  const [pendingDelete, setPendingDelete] = useState<CapabilityDeleteTarget | null>(null)

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase()
    return skills
      .filter((skill) => scope === 'all' || skill.scope === scope)
      .filter((skill) => !q || `${skill.name} ${skill.description}`.toLowerCase().includes(q))
  }, [skills, query, scope])

  const filteredMcp = useMemo(() => {
    const q = query.trim().toLowerCase()
    return mcp.filter((server) => !q || `${server.name} ${server.command ?? ''} ${server.url ?? ''}`.toLowerCase().includes(q))
  }, [mcp, query])

  const filteredPlugins = useMemo(() => {
    const q = query.trim().toLowerCase()
    return plugins
      .filter((plugin) => scope === 'all' || plugin.scope === scope)
      .filter((plugin) => !q || `${plugin.name} ${plugin.description ?? ''} ${plugin.path}`.toLowerCase().includes(q))
  }, [plugins, query, scope])

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase()
    return tools.filter((tool) => !q || `${tool.name} ${tool.description} ${tool.tag}`.toLowerCase().includes(q))
  }, [tools, query])

  const copy = (text: string): void => {
    void navigator.clipboard.writeText(text)
    toast('success', '已复制')
  }

  const sectionTitle =
    section === 'skills' ? '技能' : section === 'plugins' ? '插件' : section === 'mcp' ? 'MCP 服务' : '内置工具'
  const masterOn =
    section === 'skills'
      ? settings.enableSkills
      : section === 'plugins'
        ? settings.enablePlugins
        : section === 'mcp'
          ? settings.enableMcp
          : true

  const capabilityLocation = (target: CapabilityDeleteTarget): string => {
    if (target.kind !== 'mcp') return target.id
    const base =
      target.scope === 'project' ? (activeProject?.path ?? '当前项目') : (piInfo?.configDir ?? '~/.pi/agent')
    return `${base.replace(/\\/gu, '/').replace(/\/+$/u, '')}/mcp.json`
  }

  const deleteSpec = pendingDelete
    ? capabilityConfirm(
        pendingDelete.kind,
        pendingDelete.name ?? pendingDelete.id,
        pendingDelete.scope,
        capabilityLocation(pendingDelete)
      )
    : null

  const confirmDelete = (): void => {
    if (!pendingDelete) return
    const target = pendingDelete
    setPendingDelete(null)
    void deleteCapability(target)
  }

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="cap-layout">
          <nav className="cap-nav">
            <button className={cn('cap-item', section === 'skills' && 'active')} onClick={() => setSection('skills')}>
              <Boxes size={13} /> 技能 <span className="n">{skills.length}</span>
            </button>
            <button className={cn('cap-item', section === 'plugins' && 'active')} onClick={() => setSection('plugins')}>
              <Puzzle size={13} /> 插件 <span className="n">{plugins.length}</span>
            </button>
            <button className={cn('cap-item', section === 'mcp' && 'active')} onClick={() => setSection('mcp')}>
              <Plug size={13} /> MCP 服务 <span className="n">{mcp.length}</span>
            </button>
            <button className={cn('cap-item', section === 'tools' && 'active')} onClick={() => setSection('tools')}>
              <Wrench size={13} /> 内置工具 <span className="n">{tools.length}</span>
            </button>
            <div style={{ height: 1, background: 'var(--border)', margin: '8px 4px' }} />
            <button className="cap-item" onClick={() => void window.piStudio.app.showItemInFolder(piInfo?.configDir ?? '')}>
              <FolderOpen size={13} /> 打开配置目录
            </button>
            <button className="cap-item" onClick={() => void refreshAll()}>
              <RefreshCw size={13} /> 重新扫描
            </button>
          </nav>

          <div>
            <div className="cap-head">
              <div>
                <h1>{sectionTitle}</h1>
                <p>
                  {section === 'skills'
                    ? '技能是带说明的指令包，pi 会按需加载；在输入框里用 /skill:名称 显式调用。'
                    : section === 'plugins'
                      ? '插件（pi 扩展）是运行在 pi 进程内的 TypeScript 模块，可注册工具、命令与生命周期钩子；单个开关会写入 settings.json 的 extensions 覆盖项。'
                      : section === 'mcp'
                        ? 'MCP 服务为 pi 提供额外的工具能力，配置在用户级或项目级 mcp.json 中。'
                        : 'pi 自身只有这些工具：8 个内置工具与 2 个内置扩展工具。默认仅启用 read、bash、edit、write；右侧开关会在启动 pi 时以 --tools 覆盖，新建对话生效。'}
                </p>
              </div>
              <div className="cap-head-actions">
                {section !== 'tools' && (
                  <span className="cap-master">
                    {sectionTitle}总开关
                    <Switch
                      size="sm"
                      checked={masterOn}
                      onChange={(next) => void setCapabilityGroup(section, next)}
                      label={`${sectionTitle}总开关`}
                    />
                  </span>
                )}
                <button className="btn outline sm" onClick={() => navigate('workbench')}>
                  <Terminal size={12} /> 去工作台
                </button>
              </div>
            </div>

            <div className="cap-toolbar">
              {(section === 'skills' || section === 'plugins') && (
                <div className="seg">
                  <button className={cn(scope === 'all' && 'on')} onClick={() => setScope('all')}>
                    全部
                  </button>
                  <button className={cn(scope === 'user' && 'on')} onClick={() => setScope('user')}>
                    用户级
                  </button>
                  <button className={cn(scope === 'project' && 'on')} onClick={() => setScope('project')}>
                    项目级
                  </button>
                </div>
              )}
              <label className="search-wide">
                <Search size={13} style={{ color: 'var(--text-faint)' }} />
                <input value={query} placeholder="搜索名称或描述" onChange={(event) => setQuery(event.target.value)} />
              </label>
            </div>

            {section === 'skills' && (
              <>
                {filteredSkills.map((skill) => (
                  <div className="skill-card" key={skill.path}>
                    <div className="skill-main">
                      <span className="skill-ico">
                        <Sparkles size={15} />
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="skill-title">/skill:{skill.name}</div>
                        <div className="skill-tags">
                          <span className={cn('tag', skill.scope === 'project' ? 'violet' : 'gray')}>
                            {skill.scope === 'project' ? '项目级' : '用户级'}
                          </span>
                          <span className="tag gray">
                            <Package size={9} /> {skill.dir.split(/[\\/]/).slice(-2, -1)[0] || 'skills'}
                          </span>
                        </div>
                      </div>
                      <div className="skill-side">
                        <Switch
                          size="sm"
                          checked={skill.enabled}
                          disabled={!settings.enableSkills}
                          label={`${skill.name} 开关`}
                          title={
                            settings.enableSkills
                              ? skill.enabled
                                ? '点击停用该技能'
                                : '点击启用该技能'
                              : '技能分类总开关已关闭，子开关暂不可操作'
                          }
                          onChange={(next) =>
                            void setCapabilityEnabled({
                              kind: 'skill',
                              id: skill.dir,
                              scope: skill.scope,
                              enabled: next
                            })
                          }
                        />
                        <button className="icon-button tiny" title="复制调用命令" onClick={() => copy(`/skill:${skill.name} `)}>
                          <Copy size={12} />
                        </button>
                        <button className="icon-button tiny" title="打开所在目录" onClick={() => void window.piStudio.app.showItemInFolder(skill.path)}>
                          <FolderOpen size={12} />
                        </button>
                        <button
                          className="icon-button tiny danger"
                          title="删除该技能…"
                          onClick={() =>
                            setPendingDelete({ kind: 'skill', id: skill.dir, scope: skill.scope, name: skill.name })
                          }
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    {skill.description && <div className="skill-desc">{skill.description}</div>}
                    <div className="skill-path" title={skill.path}>
                      {skill.path}
                    </div>
                  </div>
                ))}
                {filteredSkills.length === 0 && (
                  <div className="mc-card">
                    <h3>没有找到技能</h3>
                    <p className="card-desc">
                      技能目录：<span className="mono">{piInfo?.configDir}/skills</span>、项目内的{' '}
                      <span className="mono">.pi/skills</span> 与 <span className="mono">.agents/skills</span>。
                      放入带 SKILL.md 的目录后点击「重新扫描」。
                    </p>
                    <button className="btn outline sm" onClick={() => void window.piStudio.app.showItemInFolder(`${piInfo?.configDir}/skills`)}>
                      <FolderOpen size={12} /> 打开技能目录
                    </button>
                  </div>
                )}
              </>
            )}

            {section === 'mcp' && (
              <>
                {filteredMcp.map((server) => (
                  <div className="mcp-row" key={`${server.scope}-${server.name}`}>
                    <span className="skill-ico">
                      {server.url ? <Globe size={15} /> : <Server size={15} />}
                    </span>
                    <div className="main">
                      <div className="name">{server.name}</div>
                      <div className="cmd" title={server.command || server.url}>
                        {server.command || server.url || '—'}
                      </div>
                    </div>
                    <span className={cn('tag', server.scope === 'project' ? 'violet' : 'gray')}>
                      {server.scope === 'project' ? '项目级' : '用户级'}
                    </span>
                    <span className={cn('tag', server.enabled ? '' : 'gray')}>
                      {server.enabled ? (
                        <>
                          <Check size={9} /> 已启用
                        </>
                      ) : (
                        '已停用'
                      )}
                    </span>
                    <button
                      className="icon-button tiny danger"
                      title="删除该 MCP 服务…"
                      onClick={() =>
                        setPendingDelete({ kind: 'mcp', id: server.name, scope: server.scope, name: server.name })
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                    <Switch
                      size="sm"
                      checked={server.enabled}
                      disabled={!settings.enableMcp}
                      label={`${server.name} 开关`}
                      title={
                        settings.enableMcp
                          ? server.enabled
                            ? '点击停用该服务'
                            : '点击启用该服务'
                          : 'MCP 分类总开关已关闭，子开关暂不可操作'
                      }
                      onChange={(next) =>
                        void setCapabilityEnabled({
                          kind: 'mcp',
                          id: server.name,
                          scope: server.scope,
                          enabled: next
                        })
                      }
                    />
                  </div>
                ))}
                {filteredMcp.length === 0 && (
                  <div className="mc-card">
                    <h3>还没有 MCP 服务</h3>
                    <p className="card-desc">
                      在 <span className="mono">{piInfo?.configDir}/mcp.json</span> 或项目的{' '}
                      <span className="mono">.pi/mcp.json</span> 中声明服务后，回到这里重新扫描即可看到。
                    </p>
                    <button className="btn outline sm" onClick={() => void window.piStudio.app.showItemInFolder(`${piInfo?.configDir}/mcp.json`)}>
                      <ExternalLink size={12} /> 打开 mcp.json
                    </button>
                  </div>
                )}
              </>
            )}

            {section === 'plugins' && (
              <>
                {filteredPlugins.map((plugin) => (
                  <div className="mcp-row" key={`${plugin.scope}-${plugin.path}`}>
                    <span className="skill-ico">
                      <Puzzle size={15} />
                    </span>
                    <div className="main">
                      <div className="name">{plugin.name}</div>
                      <div className="cmd" title={plugin.path}>
                        {plugin.description || plugin.path}
                      </div>
                    </div>
                    <span className={cn('tag', plugin.scope === 'project' ? 'violet' : 'gray')}>
                      {plugin.scope === 'project' ? '项目级' : '用户级'}
                    </span>
                    <button
                      className="icon-button tiny"
                      title="打开插件位置"
                      onClick={() => void window.piStudio.app.showItemInFolder(plugin.path)}
                    >
                      <FolderOpen size={12} />
                    </button>
                    <button
                      className="icon-button tiny danger"
                      title="删除该插件…"
                      onClick={() =>
                        setPendingDelete({
                          kind: 'plugin',
                          id: plugin.dir ?? plugin.path,
                          scope: plugin.scope,
                          name: plugin.name
                        })
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                    <Switch
                      size="sm"
                      checked={plugin.enabled}
                      disabled={!settings.enablePlugins}
                      label={`${plugin.name} 开关`}
                      title={
                        settings.enablePlugins
                          ? plugin.enabled
                            ? '点击停用该插件'
                            : '点击启用该插件'
                          : '插件分类总开关已关闭，子开关暂不可操作'
                      }
                      onChange={(next) =>
                        void setCapabilityEnabled({
                          kind: 'plugin',
                          id: plugin.path,
                          scope: plugin.scope,
                          enabled: next
                        })
                      }
                    />
                  </div>
                ))}
                {filteredPlugins.length === 0 && (
                  <div className="mc-card">
                    <h3>没有找到插件</h3>
                    <p className="card-desc">
                      插件目录：<span className="mono">{piInfo?.configDir}/extensions</span> 或项目内的{' '}
                      <span className="mono">.pi/extensions</span>。放入 .ts / .js 扩展后点击「重新扫描」。
                    </p>
                    <button className="btn outline sm" onClick={() => void window.piStudio.app.showItemInFolder(`${piInfo?.configDir}/extensions`)}>
                      <FolderOpen size={12} /> 打开插件目录
                    </button>
                  </div>
                )}
              </>
            )}

            {section === 'tools' && (
              <>
                {filteredTools.map((tool) => (
                  <div className="mcp-row" key={tool.name}>
                    <span className="skill-ico">
                      {tool.source === 'extension' ? <Puzzle size={15} /> : <Wrench size={15} />}
                    </span>
                    <div className="main">
                      <div className="name mono">
                        {tool.name}
                        <span className={cn('tag', tool.enabled ? '' : 'gray')} style={{ marginLeft: 8 }}>
                          {tool.enabled ? '已启用' : tool.defaultEnabled ? '已停用' : '默认关闭'}
                        </span>
                      </div>
                      <div className="cmd" style={{ whiteSpace: 'normal', fontFamily: 'var(--font-ui)', fontSize: 11 }}>
                        {tool.description}
                      </div>
                    </div>
                    <span className="tag gray">{tool.tag}</span>
                    <Switch
                      size="sm"
                      checked={tool.enabled}
                      label={`${tool.name} 开关`}
                      title={tool.enabled ? '点击停用该工具' : '点击启用该工具'}
                      onChange={(next) => void setToolEnabled(tool.name, next)}
                    />
                  </div>
                ))}
                {filteredTools.length === 0 && (
                  <div className="mc-card">
                    <h3>没有匹配的工具</h3>
                    <p className="card-desc">清空搜索词可查看 pi 的 10 个内置工具。</p>
                  </div>
                )}
                <div className="cap-note">
                  <CircleAlert size={13} />
                  <span>
                    此列表只含 pi 自身提供的工具。插件注册的工具见「插件」页，MCP 工具随服务启用，它们都不在这里。
                    开关只影响 Pi Studio 启动的 pi 进程，不改动 pi 的 <span className="mono">defaultTools</span>：与 pi
                    自身解析结果不同的项才会以 <span className="mono">--tools</span> 传入，新建对话后生效。
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null && deleteSpec !== null}
        title={deleteSpec?.title ?? ''}
        description={deleteSpec?.description}
        details={deleteSpec?.details}
        note={deleteSpec?.note}
        confirmLabel={deleteSpec?.confirmLabel}
        confirmIcon={deleteSpec?.confirmIcon}
        tone={deleteSpec?.tone ?? 'danger'}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  )
}
