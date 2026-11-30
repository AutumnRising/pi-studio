import { useEffect, useMemo, useState } from 'react'
import { FolderOpen, HardDrive, KeyRound, Loader2, Server, Terminal, X } from 'lucide-react'
import type { LocalServiceConfig, ProviderConfig, ProviderDraft } from '@shared/types'
import { Switch } from '../Switch'
import { cn } from '../../lib/utils'

const API_OPTIONS = [
  { value: 'openai-completions', label: 'openai-completions（OpenAI 兼容 /chat/completions）' },
  { value: 'openai-responses', label: 'openai-responses（OpenAI Responses API）' },
  { value: 'anthropic-messages', label: 'anthropic-messages（Anthropic 兼容）' },
  { value: 'google-generative-ai', label: 'google-generative-ai（Gemini）' },
  { value: 'mistral-conversations', label: 'mistral-conversations' },
  { value: 'bedrock-converse-stream', label: 'bedrock-converse-stream（AWS Bedrock）' }
]

interface Template {
  key: string
  label: string
  hint: string
  api: string
  baseUrl: string
  local: boolean
  /** Provider ID 建议值：只在用户尚未填写时自动带入 */
  id?: string
  script?: string
  keyPlaceholder?: string
}

const TEMPLATES: Template[] = [
  {
    key: 'deepseek',
    label: 'DeepSeek 官方',
    hint: 'V4.1 Flash（deepseek-flash）、1M 上下文、支持图片',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com',
    local: false,
    id: 'deepseek',
    keyPlaceholder: 'sk-...'
  },
  {
    key: 'openai',
    label: 'OpenAI 兼容 API',
    hint: 'OpenAI、DeepSeek、OpenRouter、各类中转站',
    api: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    local: false,
    keyPlaceholder: 'sk-...'
  },
  {
    key: 'anthropic',
    label: 'Anthropic 兼容',
    hint: 'Claude 官方或兼容网关',
    api: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    local: false,
    keyPlaceholder: 'sk-ant-...'
  },
  {
    key: 'ollama',
    label: 'Ollama（本地）',
    hint: '本机 11434 端口，自动执行 ollama serve',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    local: true,
    script: 'ollama serve'
  },
  {
    key: 'llamacpp',
    label: 'llama.cpp / vLLM（本地）',
    hint: '本机 OpenAI 兼容服务，可绑定启动脚本',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:8080/v1',
    local: true
  }
]

interface Props {
  open: boolean
  provider?: ProviderConfig
  existingIds: string[]
  onClose: () => void
  onSaved: (providers: ProviderConfig[]) => void
}

type LocalForm = {
  enabled: boolean
  script: string
  cwd: string
  healthUrl: string
  readySeconds: string
  autoStart: boolean
  stopOnExit: boolean
  stopScript: string
}

function localToForm(local?: LocalServiceConfig): LocalForm {
  return {
    enabled: Boolean(local),
    script: local?.script ?? '',
    cwd: local?.cwd ?? '',
    healthUrl: local?.healthUrl ?? '',
    readySeconds: String(Math.round((local?.readyTimeout ?? 60_000) / 1000)),
    autoStart: local?.autoStart ?? true,
    stopOnExit: local?.stopOnExit ?? true,
    stopScript: local?.stopScript ?? ''
  }
}

/**
 * Provider 编辑弹窗：远程 API 与本地模型服务共用一套表单。
 * 本地服务的启动脚本等配置写入 Pi Studio 设置，不污染 pi 的 models.json。
 */
export function ProviderDialog({ open, provider, existingIds, onClose, onSaved }: Props): React.JSX.Element | null {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [api, setApi] = useState('openai-completions')
  const [apiKey, setApiKey] = useState('')
  const [clearApiKey, setClearApiKey] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [local, setLocal] = useState<LocalForm>(localToForm())
  const [template, setTemplate] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setId(provider?.id ?? '')
    setName(provider?.name ?? '')
    setBaseUrl(provider?.baseUrl ?? '')
    setApi(provider?.api || 'openai-completions')
    setApiKey('')
    setClearApiKey(false)
    setShowKey(false)
    setLocal(localToForm(provider?.local))
    setTemplate(null)
    setSaving(false)
    setError(null)
  }, [open, provider])

  const editing = Boolean(provider)
  const idConflict = useMemo(
    () => !editing && id.trim().length > 0 && existingIds.includes(id.trim()),
    [editing, existingIds, id]
  )

  if (!open) return null

  const applyTemplate = (item: Template): void => {
    setTemplate(item.key)
    setApi(item.api)
    setBaseUrl(item.baseUrl)
    if (item.id && !id.trim()) {
      setId(item.id)
      if (!name.trim()) setName(item.label)
    }
    if (item.local) {
      setLocal((prev) => ({
        ...prev,
        enabled: true,
        script: prev.script || item.script || ''
      }))
    } else {
      setLocal((prev) => ({ ...prev, enabled: false }))
    }
  }

  const pickScript = async (): Promise<void> => {
    const path = await window.piStudio.models.pickScript()
    if (path) setLocal((prev) => ({ ...prev, script: path }))
  }

  const pickCwd = async (): Promise<void> => {
    const path = await window.piStudio.app.pickFolder('选择启动脚本的工作目录')
    if (path) setLocal((prev) => ({ ...prev, cwd: path }))
  }

  const submit = async (): Promise<void> => {
    setError(null)
    const providerId = id.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(providerId)) {
      setError('Provider ID 只能包含字母、数字、点、下划线和短横线，且需以字母或数字开头')
      return
    }
    if (idConflict) {
      setError(`Provider「${providerId}」已存在，请换一个 ID 或编辑已有条目`)
      return
    }
    if (!/^https?:\/\//iu.test(baseUrl.trim())) {
      setError('Base URL 需以 http:// 或 https:// 开头')
      return
    }
    if (local.enabled && !local.script.trim()) {
      setError('本地模型需要填写启动脚本或启动命令')
      return
    }
    setSaving(true)
    try {
      const draft: ProviderDraft = {
        id: providerId,
        name: name.trim() || undefined,
        baseUrl: baseUrl.trim(),
        api,
        apiKey: apiKey.trim() || undefined,
        clearApiKey,
        local: local.enabled
          ? {
              script: local.script.trim(),
              cwd: local.cwd.trim() || undefined,
              healthUrl: local.healthUrl.trim() || undefined,
              readyTimeout: Math.max(3, Number(local.readySeconds) || 60) * 1000,
              autoStart: local.autoStart,
              stopOnExit: local.stopOnExit,
              stopScript: local.stopScript.trim() || undefined
            }
          : null
      }
      const next = await window.piStudio.models.saveProvider(draft)
      onSaved(next)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="overlay center" onMouseDown={onClose}>
      <div className="modal mp-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">{editing ? `编辑 Provider「${provider?.id}」` : '添加 Provider'}</span>
          <span style={{ flex: 1 }} />
          <button className="icon-button tiny" title="关闭" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <div className="mp-dialog-body">
          {!editing && (
            <div className="mp-templates">
              {TEMPLATES.map((item) => (
                <button
                  key={item.key}
                  className={cn('mp-template', template === item.key && 'active')}
                  onClick={() => applyTemplate(item)}
                >
                  <span className="t">{item.label}</span>
                  <span className="s">{item.hint}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mp-section">
            <div className="mp-section-title">
              <Server size={12} /> 连接信息
            </div>
            <div className="mp-grid">
              <label className="mp-field">
                <span>Provider ID</span>
                <input
                  className="mp-input mono"
                  value={id}
                  disabled={editing}
                  placeholder="例如 deepseek / ollama"
                  onChange={(event) => setId(event.target.value)}
                />
              </label>
              <label className="mp-field">
                <span>显示名称（可选）</span>
                <input
                  className="mp-input"
                  value={name}
                  placeholder="例如 DeepSeek 官方"
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
            </div>
            <label className="mp-field">
              <span>Base URL</span>
              <input
                className="mp-input mono"
                value={baseUrl}
                placeholder="https://api.example.com/v1"
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </label>
            <div className="mp-grid">
              <label className="mp-field">
                <span>API 类型</span>
                <select className="mp-input" value={api} onChange={(event) => setApi(event.target.value)}>
                  {API_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="mp-field">
                <span>
                  密钥 <KeyRound size={10} />
                  {editing && provider?.hasApiKey && !clearApiKey && <i className="mp-inline-hint">已保存，留空不修改</i>}
                </span>
                <span className="mp-input-group">
                  <input
                    className="mp-input mono"
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    placeholder={provider?.hasApiKey && !clearApiKey ? '••••••••' : 'sk-... 或 $ENV_NAME'}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                  <button className="btn ghost sm" type="button" onClick={() => setShowKey((v) => !v)}>
                    {showKey ? '隐藏' : '显示'}
                  </button>
                  {editing && provider?.hasApiKey && (
                    <button
                      className={cn('btn ghost sm', clearApiKey && 'danger-text')}
                      type="button"
                      onClick={() => setClearApiKey((v) => !v)}
                    >
                      {clearApiKey ? '撤销清除' : '清除'}
                    </button>
                  )}
                </span>
              </label>
            </div>
            <p className="mp-help">
              密钥支持 pi 的写法：字面值、<span className="mono">$ENV_NAME</span> 环境变量，或{' '}
              <span className="mono">!command</span> 命令输出。Pi Studio 只写入 pi 的 models.json，不额外保存副本。
            </p>
          </div>

          <div className="mp-section">
            <div className="mp-section-title mp-switch-line">
              <HardDrive size={12} /> 本地模型服务
              <span className="mp-section-hint">使用本地模型时执行启动脚本，并在离线时自动拉起</span>
              <Switch
                checked={local.enabled}
                onChange={(next) => setLocal((prev) => ({ ...prev, enabled: next }))}
                label="启用本地服务启动脚本"
              />
            </div>
            {local.enabled ? (
              <>
                <label className="mp-field">
                  <span>启动脚本 / 命令</span>
                  <span className="mp-input-group">
                    <input
                      className="mp-input mono"
                      value={local.script}
                      placeholder="E:\models\start-llama.bat 或 ollama serve"
                      onChange={(event) => setLocal((prev) => ({ ...prev, script: event.target.value }))}
                    />
                    <button className="btn outline sm" type="button" onClick={() => void pickScript()}>
                      <FolderOpen size={12} /> 选择脚本
                    </button>
                  </span>
                </label>
                <div className="mp-grid">
                  <label className="mp-field">
                    <span>工作目录（可选）</span>
                    <span className="mp-input-group">
                      <input
                        className="mp-input mono"
                        value={local.cwd}
                        placeholder="脚本运行时的工作目录"
                        onChange={(event) => setLocal((prev) => ({ ...prev, cwd: event.target.value }))}
                      />
                      <button className="btn ghost sm" type="button" onClick={() => void pickCwd()}>
                        浏览
                      </button>
                    </span>
                  </label>
                  <label className="mp-field">
                    <span>健康检查 URL（可选）</span>
                    <input
                      className="mp-input mono"
                      value={local.healthUrl}
                      placeholder="留空则使用 <Base URL>/models"
                      onChange={(event) => setLocal((prev) => ({ ...prev, healthUrl: event.target.value }))}
                    />
                  </label>
                </div>
                <div className="mp-grid">
                  <label className="mp-field">
                    <span>启动超时（秒）</span>
                    <input
                      className="mp-input"
                      type="number"
                      min={3}
                      max={600}
                      value={local.readySeconds}
                      onChange={(event) => setLocal((prev) => ({ ...prev, readySeconds: event.target.value }))}
                    />
                  </label>
                  <label className="mp-field">
                    <span>停止脚本（可选）</span>
                    <input
                      className="mp-input mono"
                      value={local.stopScript}
                      placeholder="留空则直接结束启动进程树"
                      onChange={(event) => setLocal((prev) => ({ ...prev, stopScript: event.target.value }))}
                    />
                  </label>
                </div>
                <div className="mp-options">
                  <label className="mp-option">
                    <Switch
                      size="sm"
                      checked={local.autoStart}
                      onChange={(next) => setLocal((prev) => ({ ...prev, autoStart: next }))}
                    />
                    <span>
                      离线时自动启动
                      <i>新建或打开对话时检查健康状态，不在线则执行上面的脚本；运行中掉线会自动重启</i>
                    </span>
                  </label>
                  <label className="mp-option">
                    <Switch
                      size="sm"
                      checked={local.stopOnExit}
                      onChange={(next) => setLocal((prev) => ({ ...prev, stopOnExit: next }))}
                    />
                    <span>
                      退出时停止服务
                      <i>关闭 Pi Studio 时结束由它拉起的模型进程树</i>
                    </span>
                  </label>
                </div>
                <p className="mp-help">
                  <Terminal size={11} /> 脚本以无窗口方式在后台执行（Windows 走隐藏的 cmd.exe），不会弹出命令行窗口；实际命令与
                  stdout/stderr 会实时显示在 Provider 卡片的「启动输出」区域。.ps1 用 PowerShell 执行，.sh 用 bash 执行。
                </p>
              </>
            ) : (
              <p className="mp-help">远程 API 不需要启动脚本。若之后要在同一 Provider 下跑本地服务，再打开此开关。</p>
            )}
          </div>

          {error && <div className="mp-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn primary sm" onClick={() => void submit()} disabled={saving}>
            {saving && <Loader2 size={12} className="spin" />}
            {saving ? '保存中…' : editing ? '保存修改' : '添加 Provider'}
          </button>
        </div>
      </div>
    </div>
  )
}
