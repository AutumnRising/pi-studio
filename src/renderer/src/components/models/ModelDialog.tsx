import { useEffect, useState } from 'react'
import { Ban, Check, Download, Gauge, Image as ImageIcon, Loader2, Brain, Radar, Scissors, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import type { ModelDraft, ModelInfo, ProviderConfig, ThinkingProbeReport } from '@shared/types'
import { cn } from '../../lib/utils'
import { MAPPED_LEVELS, PROBE_LEVELS, THINKING_LABEL } from '../../lib/thinking'
import { Switch } from '../Switch'
import { useApp } from '../../store/useApp'

interface Props {
  open: boolean
  provider?: ProviderConfig
  model?: ModelInfo
  onClose: () => void
  onSaved: (providers: ProviderConfig[]) => void
}

const DEFAULT_CONTEXT = 128000
const DEFAULT_MAX_TOKENS = 16384

function numText(value: number | undefined): string {
  return value === undefined ? '' : String(value)
}

/** 在某个 provider 下新增/编辑模型。改 models.json，压缩阈值写 pi 的 settings.json。 */
export function ModelDialog({ open, provider, model, onClose, onSaved }: Props): React.JSX.Element | null {
  const piInfo = useApp((s) => s.piInfo)
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [contextWindow, setContextWindow] = useState(String(DEFAULT_CONTEXT))
  const [maxTokens, setMaxTokens] = useState(String(DEFAULT_MAX_TOKENS))
  const [reasoning, setReasoning] = useState(false)
  /**
   * 思考等级映射：字符串 = 该等级映射到的取值；null = 明确不支持（pi 会从菜单里去掉）。
   * xhigh / max 必须在这里有值才会出现在 pi 的等级列表里。
   */
  const [levelMap, setLevelMap] = useState<Record<string, string | null>>({})
  const [probing, setProbing] = useState(false)
  const [probe, setProbe] = useState<ThinkingProbeReport | null>(null)
  const [vision, setVision] = useState(false)
  const [costInput, setCostInput] = useState('0')
  const [costOutput, setCostOutput] = useState('0')
  // 自动压缩：留空 = 跟随 pi 的全局设置
  const [reserveTokens, setReserveTokens] = useState('')
  const [keepRecentTokens, setKeepRecentTokens] = useState('')
  // 采样参数：留空 = 不写进 models.json
  const [temperature, setTemperature] = useState('')
  const [topP, setTopP] = useState('')
  const [topK, setTopK] = useState('')
  const [minP, setMinP] = useState('')
  // 图片预处理：留空 = 用 pi 默认（2000×2000、4.5 MiB、质量 80）
  const [imageWidth, setImageWidth] = useState('')
  const [imageHeight, setImageHeight] = useState('')
  const [imageMaxKb, setImageMaxKb] = useState('')
  const [imageQuality, setImageQuality] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 从 Provider 的 /models 接口读取候选模型，省去手抄 model id
  const [fetching, setFetching] = useState(false)
  const [remote, setRemote] = useState<string[] | null>(null)
  const [remoteError, setRemoteError] = useState<string | null>(null)

  const defaults = piInfo?.compaction
  const globalReserve = defaults?.reserveTokens ?? 16384
  const globalKeep = defaults?.keepRecentTokens ?? 20000

  useEffect(() => {
    if (!open) return
    setId(model?.id ?? '')
    setName(model?.name ?? '')
    setContextWindow(String(model?.contextWindow || DEFAULT_CONTEXT))
    setMaxTokens(String(model?.maxTokens || DEFAULT_MAX_TOKENS))
    setReasoning(Boolean(model?.reasoning))
    setLevelMap(model?.thinkingLevelMap ? { ...model.thinkingLevelMap } : {})
    setProbe(null)
    setVision(model?.input?.includes('image') ?? false)
    setCostInput(String(model?.cost?.input ?? 0))
    setCostOutput(String(model?.cost?.output ?? 0))
    setReserveTokens(numText(model?.compaction?.reserveTokens))
    setKeepRecentTokens(numText(model?.compaction?.keepRecentTokens))
    setTemperature(numText(model?.sampling?.temperature))
    setTopP(numText(model?.sampling?.topP))
    setTopK(numText(model?.sampling?.topK))
    setMinP(numText(model?.sampling?.minP))
    setImageWidth(numText(model?.imageLimits?.maxWidth))
    setImageHeight(numText(model?.imageLimits?.maxHeight))
    setImageMaxKb(model?.imageLimits?.maxBytes ? String(Math.round(model.imageLimits.maxBytes / 1024)) : '')
    setImageQuality(numText(model?.imageLimits?.jpegQuality))
    setSaving(false)
    setError(null)
    setRemote(null)
    setRemoteError(null)
  }, [open, model])

  if (!open || !provider) return null

  const fetchModels = async (): Promise<void> => {
    setFetching(true)
    setRemoteError(null)
    try {
      const result = await window.piStudio.models.probe(provider.id)
      setRemote(result.models)
      if (result.models.length === 0) {
        setRemoteError(result.ok ? '该服务没有返回模型列表，请手动填写模型 ID' : result.error || '读取失败')
      }
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : String(err))
    } finally {
      setFetching(false)
    }
  }

  /** 空字符串 = 不设置；其余必须是数字，并按需要取整 / 限制范围 */
  const optionalNumber = (raw: string, label: string, options?: { integer?: boolean; min?: number; max?: number }): number | undefined => {
    const text = raw.trim()
    if (!text) return undefined
    const value = Number(text)
    if (!Number.isFinite(value)) throw new Error(`${label} 需要填入数字`)
    const next = options?.integer ? Math.round(value) : value
    if (options?.min !== undefined && next < options.min) throw new Error(`${label} 不能小于 ${options.min}`)
    if (options?.max !== undefined && next > options.max) throw new Error(`${label} 不能大于 ${options.max}`)
    return next
  }

  /** 提交用的映射：null 原样保留（= 明确不支持），空串视为未设置 */
  const editedLevelMap = (): Record<string, string | null> => {
    const next: Record<string, string | null> = {}
    for (const [level, value] of Object.entries(levelMap)) {
      if (value === null) next[level] = null
      else if (value.trim()) next[level] = value.trim()
    }
    return next
  }

  /** 探测端点实际接受哪些等级：接受就填同名值，拒绝就标 null，判不了的保持原样 */
  const runProbe = async (): Promise<void> => {
    const modelId = id.trim()
    if (!modelId) {
      setError('先填好模型 ID 再探测（探测要拿它发请求）')
      return
    }
    setError(null)
    setProbe(null)
    setProbing(true)
    try {
      const report = await window.piStudio.models.probeThinkingLevels(provider.id, modelId)
      setProbe(report)
      if (report.ok && report.levels.length > 0) {
        const next: Record<string, string | null> = { ...levelMap }
        for (const item of report.levels) {
          if (item.verdict === 'accepted') next[item.level] = item.value
          else if (item.verdict === 'rejected') next[item.level] = null
        }
        setLevelMap(next)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setProbing(false)
    }
  }

  /** 点档位代表：可用 ↔ 不支持。误判时手动改回来 */
  const toggleLevel = (level: string): void => {
    setLevelMap((current) => {
      const next = { ...current }
      if (next[level] === null) next[level] = level
      else delete next[level]
      return next
    })
  }

  /** 把探测得出的「不支持」标记全部撤掉，回到 pi 的默认档位列表 */
  const clearMarks = (): void => {
    setLevelMap((current) => {
      const next: Record<string, string | null> = {}
      for (const [level, value] of Object.entries(current)) {
        if (value !== null) next[level] = value
      }
      return next
    })
  }

  const contextNumber = Number(contextWindow) || 0
  const reserveForHint = reserveTokens.trim() ? Number(reserveTokens) : globalReserve
  const keepForHint = keepRecentTokens.trim() ? Number(keepRecentTokens) : globalKeep
  const triggerAt =
    contextNumber > 0 && Number.isFinite(reserveForHint) && reserveForHint >= 0 ? contextNumber - reserveForHint : 0
  const reserveExceeds = contextNumber > 0 && Number.isFinite(reserveForHint) && reserveForHint >= contextNumber
  const openAiCompatible = provider.api === 'openai-completions' || provider.api === 'openai-responses'

  const submit = async (): Promise<void> => {
    setError(null)
    if (!id.trim()) {
      setError('请填写模型 ID（发送给 API 的 model 字段）')
      return
    }
    setSaving(true)
    try {
      const sampling = {
        temperature: optionalNumber(temperature, 'temperature', { min: 0 }),
        topP: optionalNumber(topP, 'top_p', { min: 0, max: 1 }),
        topK: optionalNumber(topK, 'top_k', { integer: true, min: 0 }),
        minP: optionalNumber(minP, 'min_p', { min: 0, max: 1 })
      }
      // 关掉图片输入时不再保留尺寸设置，避免 models.json 里留下无意义的 resize
      const imageLimits = vision
        ? {
            maxWidth: optionalNumber(imageWidth, '图片最大宽度', { integer: true, min: 1 }),
            maxHeight: optionalNumber(imageHeight, '图片最大高度', { integer: true, min: 1 }),
            maxBytes: imageMaxKb.trim()
              ? Math.round((optionalNumber(imageMaxKb, '图片最大体积', { integer: true, min: 1 }) as number) * 1024)
              : undefined,
            jpegQuality: optionalNumber(imageQuality, 'JPEG 质量', { integer: true, min: 1, max: 100 })
          }
        : {}
      const compaction = {
        reserveTokens: optionalNumber(reserveTokens, '压缩余量', { integer: true, min: 0 }),
        keepRecentTokens: optionalNumber(keepRecentTokens, '保留最近 tokens', { integer: true, min: 0 })
      }
      const draft: ModelDraft = {
        id: id.trim(),
        name: name.trim() || undefined,
        reasoning,
        input: vision ? ['text', 'image'] : ['text'],
        contextWindow: optionalNumber(contextWindow, '上下文窗口', { integer: true, min: 1 }) ?? DEFAULT_CONTEXT,
        maxTokens: optionalNumber(maxTokens, '最大输出', { integer: true, min: 1 }) ?? DEFAULT_MAX_TOKENS,
        cost: {
          input: Number(costInput) || 0,
          output: Number(costOutput) || 0,
          cacheRead: model?.cost?.cacheRead ?? 0,
          cacheWrite: model?.cost?.cacheWrite ?? 0
        },
        sampling,
        imageLimits,
        compaction,
        // 关掉 reasoning 时不提交映射，避免把已有配置清空
        thinkingLevelMap: reasoning ? editedLevelMap() : undefined
      }
      const next = await window.piStudio.models.saveModel(provider.id, draft)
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
      <div className="modal mp-dialog mp-dialog-sm" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">
            {model ? `编辑模型「${model.id}」` : '添加模型'}
            <span className="mp-dialog-sub mono">{provider.id}</span>
          </span>
          <span style={{ flex: 1 }} />
          <button className="icon-button tiny" title="关闭" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <div className="mp-dialog-body">
          <label className="mp-field">
            <span>模型 ID</span>
            <input
              className="mp-input mono"
              value={id}
              placeholder="例如 qwen3-coder / gpt-4.1"
              onChange={(event) => setId(event.target.value)}
            />
          </label>
          <div className="mp-fetch">
            <button className="btn outline sm" disabled={fetching} onClick={() => void fetchModels()}>
              {fetching ? <Loader2 size={11} className="spin" /> : <Download size={11} />}
              {fetching ? '读取中…' : '从 API 读取模型列表'}
            </button>
            {remote && remote.length > 0 && <span className="mp-fetch-hint">共 {remote.length} 个，点击填入</span>}
          </div>
          {remoteError && <div className="mp-error">{remoteError}</div>}
          {remote && remote.length > 0 && (
            <div className="mp-model-picks">
              {remote.map((remoteId) => (
                <button
                  key={remoteId}
                  className={cn('model-chip', remoteId === id && 'default')}
                  title={remoteId}
                  onClick={() => setId(remoteId)}
                >
                  {remoteId}
                </button>
              ))}
            </div>
          )}
          <label className="mp-field">
            <span>显示名称（可选）</span>
            <input
              className="mp-input"
              value={name}
              placeholder="在模型选择器里显示的名字"
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          <div className="mp-options">
            <label className="mp-option">
              <Switch size="sm" checked={reasoning} onChange={setReasoning} />
              <span>
                支持思考 / reasoning
                <i>pi 会按模型的 thinkingLevelMap 发送思考参数</i>
              </span>
            </label>
            <label className="mp-option">
              <Switch size="sm" checked={vision} onChange={setVision} />
              <span>
                支持图片输入
                <i>允许在对话中附带图片</i>
              </span>
            </label>
          </div>

          {reasoning && (
            <div className="mp-section">
              <div className="mp-section-title">
                <Brain size={12} /> 思考等级映射
                <span className="mp-section-hint">探一次就知道这个端点认哪些档，之后不用猜</span>
                <button
                  type="button"
                  className="btn outline sm mp-probe-btn"
                  disabled={probing || !openAiCompatible}
                  title={
                    openAiCompatible
                      ? '按模型 ID 逐档发一次极小请求，看服务端接受哪些 reasoning_effort'
                      : `${provider.api} 没有 reasoning_effort，无法自动探测`
                  }
                  onClick={() => void runProbe()}
                >
                  {probing ? <Loader2 size={11} className="spin" /> : <Radar size={11} />}
                  {probing ? '探测中…' : '自动探测'}
                </button>
              </div>

              <div className="tl-chips">
                {PROBE_LEVELS.map((level) => {
                  const value = levelMap[level]
                  const state = value === null ? 'off' : value ? 'on' : 'unset'
                  return (
                    <button
                      key={level}
                      type="button"
                      className={cn('tl-chip', state)}
                      title={
                        state === 'off'
                          ? `${THINKING_LABEL[level] ?? level}：标记为不支持（点击恢复）`
                          : state === 'on'
                            ? `${THINKING_LABEL[level] ?? level}：发送 reasoning_effort=${value}（点击标记为不支持）`
                            : `${THINKING_LABEL[level] ?? level}：未启用（点击启用，默认值 ${level}）`
                      }
                      onClick={() => toggleLevel(level)}
                    >
                      {state === 'on' ? <Check size={10} /> : state === 'off' ? <Ban size={10} /> : null}
                      {THINKING_LABEL[level] ?? level}
                    </button>
                  )
                })}
                <span className="tl-chips-note">点档位可改</span>
                {Object.values(levelMap).some((value) => value === null) && (
                  <button type="button" className="tl-clear" onClick={clearMarks}>
                    全部撤销
                  </button>
                )}
              </div>

              {probe && (
                <div className={cn('tl-report', !probe.ok && 'failed')}>
                  {probe.ok ? (
                    <>
                      已探测 {probe.levels.length} 档 ·{' '}
                      {probe.levels.filter((item) => item.verdict === 'accepted').length} 档可用 ·{' '}
                      {probe.levels.filter((item) => item.verdict === 'rejected').length} 档被拒
                      {probe.levels.some((item) => item.verdict === 'unknown') && ' · 其余无法判定'}
                    </>
                  ) : (
                    <>{probe.error ?? '探测失败'}</>
                  )}
                  {probe.ok &&
                    probe.levels
                      .filter((item) => item.error)
                      .slice(0, 2)
                      .map((item) => (
                        <div key={item.level} className="tl-report-line mono">
                          {item.level} · {item.error}
                        </div>
                      ))}
                </div>
              )}

              <div className="mp-grid">
                {MAPPED_LEVELS.map((level) => (
                  <label key={level} className="mp-field">
                    <span>{THINKING_LABEL[level] ?? level}（{level}）</span>
                    <input
                      className="mp-input mono"
                      value={levelMap[level] ?? ''}
                      placeholder="留空则不出现该档位"
                      onChange={(event) =>
                        setLevelMap((current) => {
                          const next = { ...current }
                          const text = event.target.value
                          if (text.trim()) next[level] = text
                          else delete next[level]
                          return next
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="mp-hint">
                「很高 / 最大」这两档必须填值才会出现在 pi 的等级菜单里（填的值原样作为{' '}
                <code>reasoning_effort</code> 发出）。端点只认 high 时填 <code>high</code> 即可；点「自动探测」会逐档试一次并
                把结果直接固定下来——被拒的档位写成 null，pi 会把它从菜单里去掉。
              </div>
            </div>
          )}

          <div className="mp-section">
            <div className="mp-section-title">
              <Gauge size={12} /> 上下文与输出
              <span className="mp-section-hint">决定占用百分比、压缩触发点与单次回复上限</span>
            </div>
            <div className="mp-grid">
              <label className="mp-field">
                <span>上下文窗口（tokens）</span>
                <input
                  className="mp-input"
                  type="number"
                  min={1}
                  value={contextWindow}
                  onChange={(event) => setContextWindow(event.target.value)}
                />
              </label>
              <label className="mp-field">
                <span>最大输出（tokens）</span>
                <input
                  className="mp-input"
                  type="number"
                  min={1}
                  value={maxTokens}
                  onChange={(event) => setMaxTokens(event.target.value)}
                />
              </label>
            </div>
            {Number(maxTokens) > Number(contextWindow) && contextNumber > 0 && (
              <p className="mp-help" style={{ color: 'var(--amber)' }}>
                <Sparkles size={11} /> 最大输出大于上下文窗口，多数 API 会拒绝这类请求；本地模型建议不超过窗口的三分之一。
              </p>
            )}
          </div>

          <div className="mp-section">
            <div className="mp-section-title">
              <Scissors size={12} /> 自动压缩
              <span className="mp-section-hint">
                {defaults?.enabled === false
                  ? '全局已关闭自动压缩'
                  : `留空跟随全局（${globalReserve.toLocaleString()} / ${globalKeep.toLocaleString()}）`}
              </span>
            </div>
            <div className="mp-grid">
              <label className="mp-field">
                <span>压缩余量（tokens）</span>
                <input
                  className="mp-input"
                  type="number"
                  min={0}
                  value={reserveTokens}
                  placeholder={`全局 ${globalReserve.toLocaleString()}`}
                  onChange={(event) => setReserveTokens(event.target.value)}
                />
              </label>
              <label className="mp-field">
                <span>保留最近（tokens）</span>
                <input
                  className="mp-input"
                  type="number"
                  min={0}
                  value={keepRecentTokens}
                  placeholder={`全局 ${globalKeep.toLocaleString()}`}
                  onChange={(event) => setKeepRecentTokens(event.target.value)}
                />
              </label>
            </div>
            <p className="mp-help" style={reserveExceeds ? { color: 'var(--amber)' } : undefined}>
              <Sparkles size={11} />
              {defaults?.enabled === false
                ? 'pi 的全局自动压缩已关闭，这里的阈值只影响之后重新开启时的行为；手动 /compact 不受影响。'
                : reserveExceeds
                  ? '压缩余量不小于上下文窗口，pi 几乎每轮都会触发压缩；小上下文本地模型建议留 4K–8K。'
                  : triggerAt > 0
                    ? `上下文超过约 ${triggerAt.toLocaleString()} tokens 时自动摘要旧消息，之后保留最近约 ${Number.isFinite(keepForHint) ? keepForHint.toLocaleString() : globalKeep} tokens。`
                    : '填好上下文窗口后，这里会显示本模型的压缩触发点。'}
            </p>
          </div>

          <div className="mp-section">
            <div className="mp-section-title">
              <SlidersHorizontal size={12} /> 采样参数
              <span className="mp-section-hint">
                {openAiCompatible ? '仅 OpenAI 兼容 API；留空则不发送' : '当前 API 类型会忽略这些字段'}
              </span>
            </div>
            <div className="mp-grid">
              <label className="mp-field">
                <span>temperature</span>
                <input
                  className="mp-input"
                  type="number"
                  step="0.05"
                  min={0}
                  value={temperature}
                  placeholder="默认"
                  onChange={(event) => setTemperature(event.target.value)}
                />
              </label>
              <label className="mp-field">
                <span>top_p</span>
                <input
                  className="mp-input"
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={topP}
                  placeholder="默认"
                  onChange={(event) => setTopP(event.target.value)}
                />
              </label>
              <label className="mp-field">
                <span>top_k</span>
                <input
                  className="mp-input"
                  type="number"
                  min={0}
                  value={topK}
                  placeholder="默认"
                  onChange={(event) => setTopK(event.target.value)}
                />
              </label>
              <label className="mp-field">
                <span>min_p</span>
                <input
                  className="mp-input"
                  type="number"
                  step="0.01"
                  min={0}
                  max={1}
                  value={minP}
                  placeholder="默认"
                  onChange={(event) => setMinP(event.target.value)}
                />
              </label>
            </div>
          </div>

          {vision && (
            <div className="mp-section">
              <div className="mp-section-title">
                <ImageIcon size={12} /> 图片预处理
                <span className="mp-section-hint">新图片进入对话前缩放；默认 2000×2000、4.5 MiB、质量 80</span>
              </div>
              <div className="mp-grid">
                <label className="mp-field">
                  <span>最大宽度（px）</span>
                  <input
                    className="mp-input"
                    type="number"
                    min={1}
                    value={imageWidth}
                    placeholder="2000"
                    onChange={(event) => setImageWidth(event.target.value)}
                  />
                </label>
                <label className="mp-field">
                  <span>最大高度（px）</span>
                  <input
                    className="mp-input"
                    type="number"
                    min={1}
                    value={imageHeight}
                    placeholder="2000"
                    onChange={(event) => setImageHeight(event.target.value)}
                  />
                </label>
                <label className="mp-field">
                  <span>最大体积（KB）</span>
                  <input
                    className="mp-input"
                    type="number"
                    min={1}
                    value={imageMaxKb}
                    placeholder="4608"
                    onChange={(event) => setImageMaxKb(event.target.value)}
                  />
                </label>
                <label className="mp-field">
                  <span>JPEG 质量（1–100）</span>
                  <input
                    className="mp-input"
                    type="number"
                    min={1}
                    max={100}
                    value={imageQuality}
                    placeholder="80"
                    onChange={(event) => setImageQuality(event.target.value)}
                  />
                </label>
              </div>
            </div>
          )}

          <div className="mp-grid">
            <label className="mp-field">
              <span>输入价格（USD / Mtok）</span>
              <input
                className="mp-input"
                type="number"
                min={0}
                step="0.01"
                value={costInput}
                onChange={(event) => setCostInput(event.target.value)}
              />
            </label>
            <label className="mp-field">
              <span>输出价格（USD / Mtok）</span>
              <input
                className="mp-input"
                type="number"
                min={0}
                step="0.01"
                value={costOutput}
                onChange={(event) => setCostOutput(event.target.value)}
              />
            </label>
          </div>
          <p className="mp-help">
            <Sparkles size={11} /> 保存后 pi 会在下一次读取模型列表时看到这个模型；压缩阈值写入 pi 的 settings.json，需要重新加载对话才会生效。
          </p>
        </div>
        {error && (
          <div className="mp-dialog-error">
            <div className="mp-error">{error}</div>
          </div>
        )}
        <div className="modal-foot">
          <button className="btn ghost sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn primary sm" onClick={() => void submit()} disabled={saving}>
            {saving && <Loader2 size={12} className="spin" />}
            {saving ? '保存中…' : model ? '保存修改' : '添加模型'}
          </button>
        </div>
      </div>
    </div>
  )
}
