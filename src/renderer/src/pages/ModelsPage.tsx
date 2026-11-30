import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  CircleDot,
  Copy,
  Cpu,
  FileJson,
  FolderOpen,
  Gauge,
  HardDrive,
  KeyRound,
  Loader2,
  Pencil,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Zap
} from 'lucide-react'
import type { LocalServiceStatus, ModelInfo, ProviderConfig, ProviderProbe } from '@shared/types'
import { useApp } from '../store/useApp'
import { openContextMenu } from '../store/contextMenu'
import { cn, formatTokens } from '../lib/utils'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ProviderDialog } from '../components/models/ProviderDialog'
import { ModelDialog } from '../components/models/ModelDialog'

type Tab = 'providers' | 'models' | 'config'

type ProbeState = ProviderProbe | { loading: true }

const API_LABEL: Record<string, string> = {
  'openai-completions': 'openai-completions',
  'openai-responses': 'openai-responses',
  'anthropic-messages': 'anthropic-messages',
  'google-generative-ai': 'google-generative-ai',
  'mistral-conversations': 'mistral-conversations',
  'bedrock-converse-stream': 'bedrock-converse-stream'
}

function serviceLabel(status?: LocalServiceStatus): { text: string; tone: string } {
  if (!status) return { text: '未检查', tone: 'idle' }
  if (status.state === 'online') return { text: '在线', tone: 'online' }
  if (status.state === 'starting') return { text: '启动中…', tone: 'starting' }
  if (status.state === 'error') return { text: '启动失败', tone: 'error' }
  if (status.running) return { text: '运行中', tone: 'starting' }
  return { text: '未在线', tone: 'idle' }
}

/** 本地服务的启动输出：显示实际命令 + 滚动日志，启动过程中实时追加 */
function ServiceConsole({ status }: { status: LocalServiceStatus }): React.JSX.Element {
  const preRef = useRef<HTMLPreElement | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const el = preRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [status.log])

  const copy = (): void => {
    void navigator.clipboard.writeText(status.log || status.command || '')
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  const placeholder = status.state === 'starting' || status.running ? '等待服务输出…' : '暂无输出'
  return (
    <div className="mp-console">
      <div className="mp-console-head">
        <Terminal size={11} />
        <span className="mp-console-title">启动输出</span>
        {status.command && (
          <code className="mp-console-cmd" title={status.command}>
            {status.command}
          </code>
        )}
        <span style={{ flex: 1 }} />
        <button className="icon-button tiny" title="复制输出" onClick={copy}>
          {copied ? <Check size={11} /> : <Copy size={11} />}
        </button>
      </div>
      <pre ref={preRef}>{status.log || placeholder}</pre>
    </div>
  )
}

export function ModelsPage(): React.JSX.Element {
  const providers = useApp((s) => s.providers)
  const piInfo = useApp((s) => s.piInfo)
  const settings = useApp((s) => s.settings)
  const refreshAll = useApp((s) => s.refreshAll)
  const applyProviders = useApp((s) => s.applyProviders)
  const toast = useApp((s) => s.toast)
  const [tab, setTab] = useState<Tab>('providers')
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [statuses, setStatuses] = useState<Record<string, LocalServiceStatus>>({})
  const [probes, setProbes] = useState<Record<string, ProbeState>>({})
  const [providerDialog, setProviderDialog] = useState<{ open: boolean; provider?: ProviderConfig }>({ open: false })
  const [modelDialog, setModelDialog] = useState<{ open: boolean; provider?: ProviderConfig; model?: ModelInfo }>({
    open: false
  })
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'provider'; provider: ProviderConfig }
    | { kind: 'model'; provider: ProviderConfig; model: ModelInfo }
    | null
  >(null)
  const [jsonPreview, setJsonPreview] = useState<string>('')

  const allModels = useMemo(
    () => providers.flatMap((provider) => provider.models.map((m) => ({ ...m, key: `${m.provider}/${m.id}`, providerRef: provider }))),
    [providers]
  )
  const fileProviders = useMemo(() => providers.filter((p) => p.fromFile), [providers])
  const builtinProviders = useMemo(() => providers.filter((p) => !p.fromFile), [providers])
  const localProviders = useMemo(() => providers.filter((p) => p.local), [providers])

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allModels.filter((model) => !q || `${model.name} ${model.id} ${model.provider}`.toLowerCase().includes(q))
  }, [allModels, query])

  const loadStatuses = useCallback(async (): Promise<void> => {
    const targets = providers.filter((provider) => provider.local)
    if (targets.length === 0) return
    const entries = await Promise.all(
      targets.map(async (provider) => {
        try {
          return [provider.id, await window.piStudio.models.localStatus(provider.id)] as const
        } catch {
          return null
        }
      })
    )
    setStatuses((prev) => {
      const next = { ...prev }
      for (const entry of entries) if (entry) next[entry[0]] = entry[1]
      return next
    })
  }, [providers])

  useEffect(() => {
    void loadStatuses()
    const timer = setInterval(() => void loadStatuses(), 8000)
    return () => clearInterval(timer)
  }, [loadStatuses])

  useEffect(
    () => window.piStudio.models.onLocalStatus((status) => setStatuses((prev) => ({ ...prev, [status.providerId]: status }))),
    []
  )

  // 配置文件页签打开时读取 models.json 原文，方便核对 Pi Studio 写入的结果
  useEffect(() => {
    if (tab !== 'config') return
    let alive = true
    void (async () => {
      try {
        const file = await window.piStudio.files.readFile(piInfo?.modelsFile ?? '')
        if (alive) setJsonPreview(file.content)
      } catch {
        if (alive) setJsonPreview('')
      }
    })()
    return () => {
      alive = false
    }
  }, [tab, piInfo?.modelsFile])

  const setDefault = async (provider: ProviderConfig, modelId: string): Promise<void> => {
    setPending(`${provider.id}/${modelId}`)
    try {
      await window.piStudio.models.setDefault(provider.id, modelId)
      toast('success', `已把默认模型设为 ${modelId}`)
      await refreshAll()
    } catch (error) {
      toast('error', `设置失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPending(null)
    }
  }

  const serviceAction = async (provider: ProviderConfig, action: 'start' | 'stop'): Promise<void> => {
    setPending(`svc:${provider.id}`)
    try {
      const status =
        action === 'start'
          ? await window.piStudio.models.startLocal(provider.id)
          : await window.piStudio.models.stopLocal(provider.id)
      setStatuses((prev) => ({ ...prev, [provider.id]: status }))
      if (action === 'start') {
        if (status.online) toast('success', `本地服务「${provider.id}」已就绪`)
        else toast('error', status.error ?? '本地服务启动失败')
      } else if (status.online) {
        toast('error', status.error ?? `本地服务「${provider.id}」仍在响应，未能停止`)
      } else {
        toast('success', `已停止本地服务「${provider.id}」`)
      }
    } catch (error) {
      toast('error', `操作失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPending(null)
    }
  }

  const probe = async (provider: ProviderConfig): Promise<void> => {
    setProbes((prev) => ({ ...prev, [provider.id]: { loading: true } }))
    try {
      const result = await window.piStudio.models.probe(provider.id)
      setProbes((prev) => ({ ...prev, [provider.id]: result }))
      if (result.ok) {
        toast(
          'success',
          `「${provider.id}」连接正常${result.latencyMs ? ` · ${result.latencyMs} ms` : ''}${result.models.length ? ` · ${result.models.length} 个模型` : ''}`
        )
      } else {
        toast('error', `「${provider.id}」连接失败：${result.error ?? '未知错误'}`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setProbes((prev) => ({ ...prev, [provider.id]: { ok: false, models: [], error: message } }))
      toast('error', `测试失败：${message}`)
    }
  }

  const stopAllLocal = async (): Promise<void> => {
    for (const provider of localProviders) {
      const status = statuses[provider.id]
      if (!status?.running && !status?.online) continue
      try {
        const next = await window.piStudio.models.stopLocal(provider.id)
        setStatuses((prev) => ({ ...prev, [provider.id]: next }))
      } catch {
        // 单个服务失败不影响其它服务
      }
    }
    toast('success', '已停止由 Pi Studio 拉起的本地服务')
  }

  const confirmDelete = async (): Promise<void> => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      const next =
        target.kind === 'provider'
          ? await window.piStudio.models.deleteProvider(target.provider.id)
          : await window.piStudio.models.deleteModel(target.provider.id, target.model.id)
      applyProviders(next)
      toast('success', target.kind === 'provider' ? `已移除 Provider「${target.provider.id}」` : `已删除模型「${target.model.id}」`)
    } catch (error) {
      toast('error', `删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await refreshAll()
      await loadStatuses()
      toast('success', '已重新读取模型配置')
    } finally {
      setRefreshing(false)
    }
  }

  const renderService = (provider: ProviderConfig): React.ReactNode => {
    if (!provider.local) return null
    const status = statuses[provider.id]
    const label = serviceLabel(status)
    const busy = pending === `svc:${provider.id}`
    return (
      <div className="mp-service">
        <div className="mp-service-main">
          <span className={cn('mp-dot', label.tone)} />
          <span className="mp-service-label">{label.text}</span>
          <span className="mp-service-script mono" title={provider.local.script}>
            <Terminal size={11} /> {provider.local.script}
          </span>
          {provider.local.autoStart && <span className="chip gray">自动启动</span>}
          {provider.local.stopOnExit && <span className="chip gray">退出时停止</span>}
          <span style={{ flex: 1 }} />
          <button
            className="btn outline sm"
            disabled={busy}
            onClick={() => void serviceAction(provider, status?.running || status?.online ? 'stop' : 'start')}
          >
            {busy ? <Loader2 size={12} className="spin" /> : status?.running || status?.online ? <Square size={11} /> : <Play size={11} />}
            {status?.running || status?.online ? '停止' : '启动'}
          </button>
        </div>
        {status?.error && (
          <div className="mp-service-error">
            <CircleAlert size={11} /> {status.error}
          </div>
        )}
        {status && (status.command || status.log) && <ServiceConsole status={status} />}
      </div>
    )
  }

  const renderProvider = (provider: ProviderConfig): React.ReactNode => {
    const isDefault = piInfo?.defaultProvider === provider.id
    const probeState = probes[provider.id]
    return (
      <div
        key={provider.id}
        className={cn('mp-card', isDefault && 'is-default')}
        onContextMenu={(event) =>
          openContextMenu(
            event,
            [
              {
                key: 'edit',
                label: '编辑 Provider…',
                icon: <Pencil size={13} />,
                onSelect: () => setProviderDialog({ open: true, provider })
              },
              {
                key: 'probe',
                label: '测试连接',
                icon: <PlugZap size={13} />,
                disabled: !provider.fromFile,
                onSelect: () => void probe(provider)
              },
              {
                key: 'add-model',
                label: '添加模型…',
                icon: <Plus size={13} />,
                disabled: !provider.fromFile,
                onSelect: () => setModelDialog({ open: true, provider })
              },
              { key: 'sep-1', separator: true },
              {
                key: 'copy-url',
                label: '复制 Base URL',
                icon: <Copy size={13} />,
                disabled: !provider.baseUrl,
                onSelect: () => {
                  void window.piStudio.clipboard.write(provider.baseUrl)
                  toast('success', '已复制 Base URL')
                }
              },
              {
                key: 'copy-id',
                label: '复制 Provider ID',
                icon: <Copy size={13} />,
                onSelect: () => {
                  void window.piStudio.clipboard.write(provider.id)
                  toast('success', '已复制 Provider ID')
                }
              },
              { key: 'sep-2', separator: true },
              {
                key: 'delete',
                label: provider.fromFile ? '删除 Provider…' : '移除覆盖…',
                icon: <Trash2 size={13} />,
                danger: true,
                onSelect: () => setDeleteTarget({ kind: 'provider', provider })
              }
            ],
            provider.name || provider.id
          )
        }
      >
        <div className="mp-card-head">
          <span className="mp-logo">{provider.id.slice(0, 2).toUpperCase()}</span>
          <div className="mp-head-main">
            <div className="mp-title">
              <span className="mp-name">{provider.name || provider.id}</span>
              {provider.name && provider.name !== provider.id && <span className="mp-id mono">{provider.id}</span>}
              {provider.fromFile ? (
                <span className="chip outline">{API_LABEL[provider.api] || provider.api || 'api'}</span>
              ) : (
                <span className="chip gray">pi 内置</span>
              )}
              {provider.local && <span className="chip accent">本地</span>}
              {isDefault && (
                <span className="chip green">
                  <Check size={9} /> 默认
                </span>
              )}
            </div>
            <div className="mp-url mono" title={provider.baseUrl}>
              {provider.baseUrl || '使用 pi 内置地址'}
            </div>
          </div>
          <div className="mp-card-actions">
            <button className="icon-button tiny" title="测试连接" disabled={!provider.fromFile} onClick={() => void probe(provider)}>
              {probeState && 'loading' in probeState ? <Loader2 size={12} className="spin" /> : <PlugZap size={12} />}
            </button>
            <button
              className="icon-button tiny"
              title="添加模型"
              disabled={!provider.fromFile}
              onClick={() => setModelDialog({ open: true, provider })}
            >
              <Plus size={12} />
            </button>
            <button className="icon-button tiny" title="编辑 Provider" onClick={() => setProviderDialog({ open: true, provider })}>
              <Pencil size={12} />
            </button>
            <button
              className="icon-button tiny danger"
              title={provider.fromFile ? '删除 Provider' : '移除覆盖'}
              onClick={() => setDeleteTarget({ kind: 'provider', provider })}
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>

        <div className="mp-meta">
          <span className="mp-meta-item">
            <KeyRound size={10} /> {provider.hasApiKey ? '已配置密钥' : provider.local ? '本地服务，无需密钥' : '未配置密钥'}
          </span>
          <span className="mp-meta-item">
            <Sparkles size={10} /> {provider.models.length} 个模型
          </span>
          {probeState && !('loading' in probeState) && (
            <span className={cn('mp-meta-item', probeState.ok ? 'ok' : 'bad')}>
              {probeState.ok ? <Check size={10} /> : <CircleAlert size={10} />}
              {probeState.ok
                ? `连接正常${probeState.latencyMs ? ` · ${probeState.latencyMs} ms` : ''}${probeState.models.length ? ` · ${probeState.models.length} 个模型` : ''}`
                : probeState.error || '连接失败'}
            </span>
          )}
        </div>

        {renderService(provider)}

        <div className="model-chips">
          {provider.models.slice(0, 16).map((model) => {
            const active = piInfo?.defaultProvider === provider.id && piInfo?.defaultModel === model.id
            return (
              <button
                key={model.id}
                className={cn('model-chip', active && 'default')}
                title={`${model.id}\n上下文 ${formatTokens(model.contextWindow)} · 输出 ${formatTokens(model.maxTokens)}${model.fromFile ? '\n点击设为默认' : ''}`}
                onClick={() => void setDefault(provider, model.id)}
              >
                {pending === `${provider.id}/${model.id}` ? <span className="spinner" /> : <CircleDot size={9} />}
                {model.name || model.id}
              </button>
            )
          })}
          {provider.models.length > 16 && <span className="model-chip">+{provider.models.length - 16}</span>}
          {provider.models.length === 0 && (
            <button className="model-chip" onClick={() => setModelDialog({ open: true, provider })}>
              <Plus size={9} /> 添加第一个模型
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="mc-tabs">
          <button className={cn('mc-tab', tab === 'providers' && 'active')} onClick={() => setTab('providers')}>
            <Cpu size={12} /> Provider <i>{providers.length}</i>
          </button>
          <button className={cn('mc-tab', tab === 'models' && 'active')} onClick={() => setTab('models')}>
            <Sparkles size={12} /> 模型 <i>{allModels.length}</i>
          </button>
          <button className={cn('mc-tab', tab === 'config' && 'active')} onClick={() => setTab('config')}>
            <FileJson size={12} /> 配置文件
          </button>
        </div>

        <div className="mc-banner">
          <span className="ico">
            <Zap size={15} />
          </span>
          <span>
            <div className="t">
              当前默认模型：
              <span className="mono">
                {piInfo?.defaultProvider ? `${piInfo.defaultProvider}/${piInfo.defaultModel ?? ''}` : '未设置（使用 pi 的启动选择）'}
              </span>
            </div>
            <div className="s">
              模型来自 <span className="mono">{piInfo?.modelsFile || '~/.pi/agent/models.json'}</span>
              ；本地服务的启动脚本保存在 Pi Studio 设置中，模型的压缩阈值写入 pi 的{' '}
              <span className="mono">settings.json</span>，两者都不会混进 <span className="mono">models.json</span>。
            </div>
          </span>
          <button className="btn outline sm" onClick={() => void refresh()} disabled={refreshing}>
            <RefreshCw size={12} className={refreshing ? 'spin' : undefined} /> 重新读取
          </button>
        </div>

        {tab === 'providers' && (
          <>
            <div className="mp-toolbar">
              <div className="mp-toolbar-text">
                <strong>Provider</strong>
                <span>远程 API 与本地模型服务都在这里管理；点击模型芯片可设为默认。</span>
              </div>
              <button className="btn primary sm" onClick={() => setProviderDialog({ open: true })}>
                <Plus size={12} /> 添加 Provider
              </button>
            </div>

            {fileProviders.map(renderProvider)}

            {fileProviders.length === 0 && (
              <div className="mp-empty">
                <Server size={16} />
                <div>
                  <strong>还没有自定义 Provider</strong>
                  <p>用「添加 Provider」接入 DeepSeek、OpenAI / Anthropic 兼容 API，或绑定一个本地模型的启动脚本。</p>
                </div>
                <button className="btn primary sm" onClick={() => setProviderDialog({ open: true })}>
                  <Plus size={12} /> 添加 Provider
                </button>
              </div>
            )}

            {builtinProviders.length > 0 && (
              <div className="mp-builtin">
                <div className="mp-section-title">
                  <Server size={12} /> pi 内置 Provider <span className="n">{builtinProviders.length}</span>
                  <span className="mp-section-hint">来自 pi 目录或已登录账号；编辑会在 models.json 中生成覆盖项</span>
                </div>
                {builtinProviders.map(renderProvider)}
              </div>
            )}

            {localProviders.length > 0 && (
              <div className="mp-tipbar">
                <HardDrive size={13} />
                <span>
                  本地模型服务由 Pi Studio 在后台启动：首次使用或服务掉线时执行启动脚本，退出应用时会结束这些进程。
                </span>
                <button className="btn ghost sm" onClick={() => void stopAllLocal()}>
                  <Square size={11} /> 停止全部本地服务
                </button>
              </div>
            )}
          </>
        )}

        {tab === 'models' && (
          <>
            <label className="search-wide" style={{ marginBottom: 12 }}>
              <Search size={13} style={{ color: 'var(--text-faint)' }} />
              <input value={query} placeholder="搜索模型名称、ID 或 provider" onChange={(event) => setQuery(event.target.value)} />
            </label>
            {fileProviders.map((provider) => {
              const models = filteredModels.filter((model) => model.provider === provider.id)
              if (models.length === 0 && query.trim()) return null
              return (
                <div className="mp-model-group" key={provider.id}>
                  <div className="mp-model-group-head">
                    <span className="mp-id mono">{provider.id}</span>
                    <span className="mp-model-count">{provider.models.length} 个模型</span>
                    <span style={{ flex: 1 }} />
                    <button className="btn outline sm" onClick={() => setModelDialog({ open: true, provider })}>
                      <Plus size={11} /> 添加模型
                    </button>
                  </div>
                  {models.map((model) => {
                    const active = piInfo?.defaultProvider === model.provider && piInfo?.defaultModel === model.id
                    return (
                      <div className="mp-model-row" key={model.key}>
                        <span className="mp-logo sm">
                          <Gauge size={13} />
                        </span>
                        <div className="mp-head-main">
                          <div className="mp-title">
                            <span className="mp-name">{model.name || model.id}</span>
                            <span className="mp-id mono">{model.id}</span>
                            {model.reasoning && <span className="chip chip-review">reasoning</span>}
                            {model.input.includes('image') && <span className="chip gray">vision</span>}
                            {model.compaction && (
                              <span
                                className="chip gray"
                                title={`自动压缩已单独设置：余量 ${
                                  model.compaction.reserveTokens ?? '跟随全局'
                                } · 保留最近 ${model.compaction.keepRecentTokens ?? '跟随全局'}`}
                              >
                                压缩
                              </span>
                            )}
                            {model.sampling && (
                              <span
                                className="chip gray"
                                title={[
                                  model.sampling.temperature !== undefined ? `temperature ${model.sampling.temperature}` : '',
                                  model.sampling.topP !== undefined ? `top_p ${model.sampling.topP}` : '',
                                  model.sampling.topK !== undefined ? `top_k ${model.sampling.topK}` : '',
                                  model.sampling.minP !== undefined ? `min_p ${model.sampling.minP}` : ''
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              >
                                采样
                              </span>
                            )}
                            {active && (
                              <span className="chip green">
                                <Check size={9} /> 默认
                              </span>
                            )}
                          </div>
                          <div className="mp-url">
                            上下文 {formatTokens(model.contextWindow)} · 输出 {formatTokens(model.maxTokens)} · $
                            {model.cost.input}/${model.cost.output} per Mtok
                          </div>
                        </div>
                        <div className="mp-card-actions">
                          <button className="btn outline sm" onClick={() => void setDefault(provider, model.id)}>
                            {pending === model.key ? <span className="spinner" /> : <Check size={11} />} 设为默认
                          </button>
                          <button
                            className="icon-button tiny"
                            title="编辑模型"
                            onClick={() => setModelDialog({ open: true, provider, model })}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            className="icon-button tiny danger"
                            title="删除模型"
                            onClick={() => setDeleteTarget({ kind: 'model', provider, model })}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {builtinProviders.length > 0 && (
              <div className="mp-model-group">
                <div className="mp-model-group-head">
                  <span className="mp-id mono">pi 内置</span>
                  <span className="mp-model-count">{builtinProviders.reduce((sum, p) => sum + p.models.length, 0)} 个模型</span>
                  <span className="mp-section-hint">内置模型不能在此删除；如需调整请添加同名 Provider 覆盖</span>
                </div>
                {filteredModels
                  .filter((model) => !model.providerRef.fromFile)
                  .map((model) => (
                    <div className="mp-model-row" key={model.key}>
                      <span className="mp-logo sm">
                        <Gauge size={13} />
                      </span>
                      <div className="mp-head-main">
                        <div className="mp-title">
                          <span className="mp-name">{model.name || model.id}</span>
                          <span className="mp-id mono">{model.provider}</span>
                        </div>
                        <div className="mp-url">
                          上下文 {formatTokens(model.contextWindow)} · 输出 {formatTokens(model.maxTokens)}
                        </div>
                      </div>
                      <div className="mp-card-actions">
                        <button className="btn outline sm" onClick={() => void setDefault(model.providerRef, model.id)}>
                          <Check size={11} /> 设为默认
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
            {filteredModels.length === 0 && <div className="rp-note">没有匹配的模型。</div>}
          </>
        )}

        {tab === 'config' && (
          <>
            <div className="mc-card">
              <h3>pi 运行时</h3>
              <p className="card-desc">Pi Studio 通过 `pi --mode rpc` 与本机 pi 通信，模型与鉴权配置由 pi 自己管理。</p>
              <div style={{ display: 'grid', gap: 7 }}>
                <div className="kv">
                  <span className="k">命令</span>
                  <span className="v mono">{piInfo?.command || settings.piCommand}</span>
                </div>
                <div className="kv">
                  <span className="k">版本</span>
                  <span className="v mono">{piInfo?.version || '未检测到'}</span>
                </div>
                <div className="kv">
                  <span className="k">配置目录</span>
                  <span className="v mono">{piInfo?.configDir}</span>
                </div>
                <div className="kv">
                  <span className="k">models.json</span>
                  <span className="v mono">{piInfo?.modelsFile}</span>
                </div>
                <div className="kv">
                  <span className="k">状态</span>
                  <span className="v">
                    {piInfo?.reachable ? (
                      <span className="chip chip-done">
                        <Check size={9} /> 可执行
                      </span>
                    ) : (
                      <span className="chip chip-wait">{piInfo?.error || '不可用'}</span>
                    )}
                  </span>
                </div>
              </div>
            </div>

            <div className="mc-card">
              <h3>模型文件</h3>
              <p className="card-desc">
                保存前会自动备份为 <span className="mono">models.json.pistudio.bak</span>；Pi Studio 只修改 providers
                中的目标条目，保留其它字段。
              </p>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <button className="btn outline sm" onClick={() => void window.piStudio.app.showItemInFolder(piInfo?.modelsFile ?? '')}>
                  <ExternalLinkIcon /> 在文件管理器中显示
                </button>
                <button className="btn ghost sm" onClick={() => void navigator.clipboard.writeText(piInfo?.modelsFile ?? '')}>
                  <Copy size={12} /> 复制路径
                </button>
              </div>
              <pre className="mp-json">{jsonPreview || '// 读取中…'}</pre>
            </div>

            <div className="mc-card">
              <h3>本地服务配置</h3>
              <p className="card-desc">
                这些启动脚本保存在 Pi Studio 的 <span className="mono">settings.json</span> 中，按 Provider ID 关联，不写入
                pi 的配置。
              </p>
              {localProviders.length === 0 && <div className="rp-note">还没有配置本地模型服务。</div>}
              {localProviders.map((provider) => {
                const status = statuses[provider.id]
                const label = serviceLabel(status)
                return (
                  <div className="mp-config-row" key={provider.id}>
                    <span className={cn('mp-dot', label.tone)} />
                    <span className="mono mp-config-id">{provider.id}</span>
                    <span className="mono mp-config-script" title={provider.local?.script}>
                      {provider.local?.script}
                    </span>
                    <span className="chip gray">{label.text}</span>
                    <button className="icon-button tiny" title="编辑" onClick={() => setProviderDialog({ open: true, provider })}>
                      <Pencil size={12} />
                    </button>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>

      <ProviderDialog
        open={providerDialog.open}
        provider={providerDialog.provider}
        existingIds={providers.map((p) => p.id)}
        onClose={() => setProviderDialog({ open: false })}
        onSaved={(next) => {
          applyProviders(next)
          toast('success', providerDialog.provider ? 'Provider 已更新' : 'Provider 已添加')
          void loadStatuses()
        }}
      />
      <ModelDialog
        open={modelDialog.open}
        provider={modelDialog.provider}
        model={modelDialog.model}
        onClose={() => setModelDialog({ open: false })}
        onSaved={(next) => {
          applyProviders(next)
          toast('success', modelDialog.model ? '模型已更新' : '模型已添加')
        }}
      />
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={
          deleteTarget?.kind === 'provider'
            ? `${deleteTarget.provider.fromFile ? '删除' : '移除覆盖'} Provider「${deleteTarget.provider.id}」？`
            : `删除模型「${deleteTarget?.model.id ?? ''}」？`
        }
        description={
          deleteTarget?.kind === 'provider'
            ? '会从 pi 的 models.json 移除该 Provider 条目，并清理 Pi Studio 保存的本地服务启动配置。'
            : '会从 models.json 中移除该模型条目，不影响已保存的对话记录。'
        }
        details={
          deleteTarget?.kind === 'provider'
            ? [
                { label: 'Base URL', value: deleteTarget.provider.baseUrl || '（使用内置地址）' },
                { label: '模型数量', value: `${deleteTarget.provider.models.length} 个` },
                ...(deleteTarget.provider.local
                  ? [{ label: '本地脚本', value: deleteTarget.provider.local.script }]
                  : [])
              ]
            : [
                { label: 'Provider', value: deleteTarget?.provider.id ?? '' },
                { label: '上下文', value: formatTokens(deleteTarget?.model.contextWindow ?? 0) }
              ]
        }
        note={
          deleteTarget?.kind === 'provider' && deleteTarget.provider.local
            ? '该 Provider 关联的本地服务会先停止，但不会删除任何模型文件或脚本。'
            : '不会删除任何本地文件。'
        }
        confirmLabel={deleteTarget?.kind === 'provider' ? '删除 Provider' : '删除模型'}
        confirmIcon={<Trash2 size={12} />}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  )
}

function ExternalLinkIcon(): React.JSX.Element {
  return <FolderOpen size={12} />
}
