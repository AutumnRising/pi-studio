import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import type {
  LocalServiceConfig,
  ModelCost,
  ModelDraft,
  ModelImageLimits,
  ModelSampling,
  ProviderDraft,
  ProviderProbe,
  ThinkingLevelProbe,
  ThinkingProbeReport
} from '@shared/types'
import { piModelsFile } from './paths'
import { removeCompactionOverride, removeCompactionOverrides, saveCompactionOverride } from './piCompaction'
import { getSettings, updateSettings } from './store'

interface RawModel {
  id?: string
  name?: string
  reasoning?: boolean
  input?: string[]
  contextWindow?: number
  maxTokens?: number
  cost?: Partial<ModelCost>
  samplingParams?: Record<string, unknown>
  inputLimits?: {
    images?: { resize?: Record<string, unknown>; [key: string]: unknown }
    [key: string]: unknown
  }
  [key: string]: unknown
}

interface RawProvider {
  name?: string
  baseUrl?: string
  api?: string
  apiKey?: string
  models?: RawModel[]
  [key: string]: unknown
}

interface RawModelsFile {
  $schema?: string
  providers?: Record<string, RawProvider>
  [key: string]: unknown
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u

async function readModelsFile(): Promise<RawModelsFile> {
  try {
    const parsed = JSON.parse(await readFile(piModelsFile(), 'utf8')) as RawModelsFile
    if (!parsed || typeof parsed !== 'object') return { providers: {} }
    if (!parsed.providers || typeof parsed.providers !== 'object') parsed.providers = {}
    return parsed
  } catch {
    return { $schema: 'https://pi.dev/schemas/models.schema.json', providers: {} }
  }
}

async function writeModelsFile(file: RawModelsFile): Promise<void> {
  const target = piModelsFile()
  if (existsSync(target)) {
    try {
      await copyFile(target, `${target}.pistudio.bak`)
    } catch {
      // 备份失败不阻断保存
    }
  }
  if (!file.$schema) file.$schema = 'https://pi.dev/schemas/models.schema.json'
  await writeFile(target, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
}

export async function readProviderEntry(id: string): Promise<RawProvider | undefined> {
  const file = await readModelsFile()
  return file.providers?.[id]
}

export async function getLocalConfig(id: string): Promise<LocalServiceConfig | undefined> {
  const settings = await getSettings()
  return settings.localServices?.[id]
}

async function saveLocalConfig(id: string, local: LocalServiceConfig | null): Promise<void> {
  const settings = await getSettings()
  const next: Record<string, LocalServiceConfig> = { ...(settings.localServices ?? {}) }
  if (local) next[id] = local
  else delete next[id]
  await updateSettings({ localServices: next })
}

function normalizeCost(cost?: Partial<ModelCost>): ModelCost {
  return {
    input: Number(cost?.input) || 0,
    output: Number(cost?.output) || 0,
    cacheRead: Number(cost?.cacheRead) || 0,
    cacheWrite: Number(cost?.cacheWrite) || 0
  }
}

function normalizeLocal(local: LocalServiceConfig): LocalServiceConfig {
  const script = local.script.trim()
  if (!script) throw new Error('本地服务需要填写启动脚本或启动命令')
  return {
    script,
    cwd: local.cwd?.trim() || undefined,
    healthUrl: local.healthUrl?.trim() || undefined,
    readyTimeout: Math.min(Math.max(Number(local.readyTimeout) || 60_000, 3_000), 600_000),
    autoStart: Boolean(local.autoStart),
    stopOnExit: Boolean(local.stopOnExit),
    stopScript: local.stopScript?.trim() || undefined
  }
}

export async function saveProvider(draft: ProviderDraft): Promise<void> {
  const id = draft.id.trim()
  if (!ID_PATTERN.test(id)) {
    throw new Error('Provider ID 只能包含字母、数字、点、下划线和短横线，且需以字母或数字开头')
  }
  const baseUrl = draft.baseUrl.trim().replace(/\/+$/u, '')
  if (!baseUrl) throw new Error('请填写 Base URL')
  if (!/^https?:\/\//iu.test(baseUrl)) throw new Error('Base URL 需以 http:// 或 https:// 开头')
  const api = draft.api.trim()
  if (!api) throw new Error('请选择 API 类型')

  const file = await readModelsFile()
  const providers = file.providers ?? {}
  const existing = providers[id] ?? {}
  const entry: RawProvider = { ...existing }

  const name = draft.name?.trim()
  if (name) entry.name = name
  else delete entry.name
  entry.baseUrl = baseUrl
  entry.api = api

  if (draft.clearApiKey) delete entry.apiKey
  else if (draft.apiKey?.trim()) entry.apiKey = draft.apiKey.trim()

  if (!Array.isArray(entry.models)) entry.models = []
  providers[id] = entry
  file.providers = providers
  await writeModelsFile(file)
  await saveLocalConfig(id, draft.local ? normalizeLocal(draft.local) : null)
}

export async function deleteProvider(id: string): Promise<void> {
  const file = await readModelsFile()
  if (file.providers) delete file.providers[id]
  await writeModelsFile(file)
  await saveLocalConfig(id, null)
  await removeCompactionOverrides(id)
}

const SAMPLING_KEYS = ['temperature', 'top_p', 'top_k', 'min_p'] as const
const RESIZE_KEYS = ['maxWidth', 'maxHeight', 'maxBytes', 'jpegQuality'] as const

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 只覆盖界面管理的四个键，models.json 里手工写的 repeat_penalty 等参数原样保留。
 * 四个键都为空时删除 samplingParams，避免留下空对象。
 */
function applySampling(entry: RawModel, current: RawModel, sampling?: ModelSampling): void {
  const params: Record<string, unknown> = { ...(current.samplingParams ?? {}) }
  for (const key of SAMPLING_KEYS) delete params[key]
  const values: Record<(typeof SAMPLING_KEYS)[number], number | undefined> = {
    temperature: finite(sampling?.temperature),
    top_p: finite(sampling?.topP),
    top_k: finite(sampling?.topK),
    min_p: finite(sampling?.minP)
  }
  for (const key of SAMPLING_KEYS) {
    const value = values[key]
    if (value !== undefined) params[key] = value
  }
  if (Object.keys(params).length > 0) entry.samplingParams = params
  else delete entry.samplingParams
}

/** 同理，只替换 images.resize，保留 maxRequestBytes、maxPerMessage 等其它限制 */
function applyImageLimits(entry: RawModel, current: RawModel, limits?: ModelImageLimits): void {
  const inputLimits: Record<string, unknown> = { ...(current.inputLimits ?? {}) }
  const images: Record<string, unknown> = { ...((current.inputLimits?.images as Record<string, unknown>) ?? {}) }
  const resize: Record<string, unknown> = { ...((current.inputLimits?.images?.resize as Record<string, unknown>) ?? {}) }
  for (const key of RESIZE_KEYS) delete resize[key]
  const values: Record<(typeof RESIZE_KEYS)[number], number | undefined> = {
    maxWidth: finite(limits?.maxWidth),
    maxHeight: finite(limits?.maxHeight),
    maxBytes: finite(limits?.maxBytes),
    jpegQuality: finite(limits?.jpegQuality)
  }
  for (const key of RESIZE_KEYS) {
    const value = values[key]
    if (value !== undefined) resize[key] = Math.round(value)
  }
  if (Object.keys(resize).length > 0) images.resize = resize
  else delete images.resize
  if (Object.keys(images).length > 0) inputLimits.images = images
  else delete inputLimits.images
  if (Object.keys(inputLimits).length > 0) entry.inputLimits = inputLimits as RawModel['inputLimits']
  else delete entry.inputLimits
}

/**
 * thinkingLevelMap：等级 → 原样发给模型服务的值（OpenAI 兼容 API 即 reasoning_effort）。
 * 界面只编辑 xhigh / max 与探测结果，其余等级保持原样；
 * 显式传 null 表示「该等级不支持」，会和其它 null 一起写回，pi 会据此从列表里去掉。
 */
function applyThinkingLevelMap(
  entry: RawModel,
  current: RawModel,
  map?: Record<string, string | null>
): void {
  const levels: Record<string, unknown> = {}
  const existing = current.thinkingLevelMap
  if (existing && typeof existing === 'object') {
    for (const [level, value] of Object.entries(existing)) {
      if (value === null) levels[level] = null
    }
  }
  for (const [level, value] of Object.entries(map ?? {})) {
    if (value === null) {
      levels[level] = null
      continue
    }
    const trimmed = typeof value === 'string' ? value.trim() : ''
    if (trimmed) levels[level] = trimmed
  }
  if (Object.keys(levels).length > 0) entry.thinkingLevelMap = levels
  else delete entry.thinkingLevelMap
}

export async function saveModel(providerId: string, draft: ModelDraft): Promise<void> {
  const modelId = draft.id.trim()
  if (!modelId) throw new Error('请填写模型 ID')
  const file = await readModelsFile()
  const provider = file.providers?.[providerId]
  if (!provider) {
    throw new Error('这是 pi 内置 Provider，请先添加同名的自定义 Provider 后再添加模型')
  }
  const models = Array.isArray(provider.models) ? provider.models : []
  const index = models.findIndex((model) => model.id === modelId)
  const current = index >= 0 ? models[index] : {}
  const entry: RawModel = {
    ...current,
    id: modelId,
    reasoning: Boolean(draft.reasoning),
    input: draft.input.includes('image') ? ['text', 'image'] : ['text'],
    contextWindow: Math.max(Number(draft.contextWindow) || 0, 1),
    maxTokens: Math.max(Number(draft.maxTokens) || 0, 1),
    cost: normalizeCost(draft.cost)
  }
  const name = draft.name?.trim()
  if (name) entry.name = name
  else delete entry.name

  applySampling(entry, current, draft.sampling)
  applyImageLimits(entry, current, draft.imageLimits)
  if (draft.thinkingLevelMap !== undefined) applyThinkingLevelMap(entry, current, draft.thinkingLevelMap)

  if (index >= 0) models[index] = entry
  else models.push(entry)
  provider.models = models
  await writeModelsFile(file)

  // 压缩阈值属于 pi 的 settings.json，与 models.json 分开写
  await saveCompactionOverride(providerId, modelId, draft.compaction)
}

export async function deleteModel(providerId: string, modelId: string): Promise<void> {
  const file = await readModelsFile()
  const provider = file.providers?.[providerId]
  if (!provider || !Array.isArray(provider.models)) return
  provider.models = provider.models.filter((model) => model.id !== modelId)
  await writeModelsFile(file)
  await removeCompactionOverride(providerId, modelId)
}

export function resolveSecret(value?: string): string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  if (raw.startsWith('!')) return undefined
  const env = raw.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u)
  if (env) return process.env[env[1]]
  return raw
}

/** 一个能识图的模型候选（只有标识，不带密钥） */
export interface VisionCandidate {
  providerId: string
  model: string
}

/**
 * 列出 models.json 里声明支持图片的模型（pi 用 `input: ['text','image']` 标能力）。
 *
 * 为什么要这个而不是“用当前会话在跑的模型”：实测同一时刻三个 provider 可能只有
 * 一个连得上（另外两个直接连不上），而签到是没人盯着时跑的，不能依赖某个会话的模型已
 * 加载；调用方应该逐个试，谁答得上来用谁。**别拿模型名推断能不能识图**（量化后缀说不了话）。
 */
export async function listVisionModels(): Promise<VisionCandidate[]> {
  const file = await readModelsFile()
  const out: VisionCandidate[] = []
  for (const [providerId, provider] of Object.entries(file.providers || {})) {
    for (const model of provider.models || []) {
      if (Array.isArray(model.input) && model.input.includes('image') && model.id) {
        out.push({ providerId, model: String(model.id) })
      }
    }
  }
  return out
}

function probeUrl(baseUrl: string, healthUrl?: string): string {
  if (healthUrl?.trim()) return healthUrl.trim()
  return `${baseUrl.replace(/\/+$/u, '')}/models`
}

/** 测试 provider 的 endpoint：用于远程 API 的连通性检查，也用于判断本地服务是否在线 */
export async function probeProvider(providerId: string, timeoutMs = 8_000): Promise<ProviderProbe> {
  const entry = await readProviderEntry(providerId)
  if (!entry) {
    return { ok: false, models: [], error: 'models.json 中没有这个 provider' }
  }
  const local = await getLocalConfig(providerId)
  const baseUrl = entry.baseUrl?.trim()
  if (!baseUrl) return { ok: false, models: [], error: '未配置 Base URL' }
  const url = probeUrl(baseUrl, local?.healthUrl)
  const key = resolveSecret(entry.apiKey)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (key) {
    if (entry.api === 'anthropic-messages') {
      headers['x-api-key'] = key
      headers['anthropic-version'] = '2023-06-01'
    } else {
      headers.Authorization = `Bearer ${key}`
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const started = Date.now()
  try {
    const response = await fetch(url, { headers, signal: controller.signal })
    const latencyMs = Date.now() - started
    const text = await response.text().catch(() => '')
    let models: string[] = []
    try {
      const parsed = JSON.parse(text) as {
        data?: Array<{ id?: string; name?: string }>
        models?: Array<{ name?: string; id?: string }>
      }
      const list = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.models) ? parsed.models : []
      models = list
        .map((item) => String(item.id ?? item.name ?? '').replace(/^models\//u, ''))
        .filter(Boolean)
        .slice(0, 100)
    } catch {
      models = []
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status, latencyMs, models, error: `鉴权失败（HTTP ${response.status}）` }
    }
    if (response.status === 404) {
      return {
        ok: true,
        status: response.status,
        latencyMs,
        models,
        error: 'endpoint 可达，但没有 /models 列表（部分服务不支持）'
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        models,
        error: `HTTP ${response.status}`
      }
    }
    return { ok: true, status: response.status, latencyMs, models }
  } catch (error) {
    // Node 的 fetch 只会抛一句 "fetch failed"，真正的原因在 cause.code 里
    const err = error as { message?: string; cause?: { code?: string; message?: string } }
    const message = err.message ?? String(error)
    const code = err.cause?.code ?? ''
    const reason =
      code === 'ECONNREFUSED'
        ? '连接被拒绝，服务未启动'
        : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
          ? '域名解析失败'
          : code === 'ECONNRESET'
            ? '连接被重置'
            : code === 'EHOSTUNREACH' || code === 'ENETUNREACH'
              ? '网络不可达'
              : ''
    return {
      ok: false,
      models: [],
      error:
        reason ||
        (/abort/iu.test(message) ? `连接超时（${Math.round(timeoutMs / 1000)} 秒）` : message.includes('ECONNREFUSED') ? '连接被拒绝，服务未启动' : err.cause?.message || message)
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 本地服务健康检查用的轻量探测：只关心是否在线，不解析模型列表 */
export async function isProviderOnline(providerId: string): Promise<boolean> {
  const result = await probeProvider(providerId)
  return result.ok
}

/** 要探测的等级：off 不需要（= 关闭思考，不发该参数），其余逐档试 */
const PROBE_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/u, '')
  if (/\/chat\/completions$/iu.test(trimmed)) return trimmed
  return `${trimmed}/chat/completions`
}

/** 从端点错误响应里挑出人能看懂的那句，截断到 200 字 */
function readErrorMessage(text: string, status: number): string {
  const raw = text.trim()
  if (!raw) return `HTTP ${status}`
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string; type?: string; param?: string } | string
      message?: string
      detail?: string
    }
    const fromObject = typeof parsed.error === 'object' ? parsed.error?.message : parsed.error
    const message = fromObject || parsed.message || parsed.detail || ''
    if (message) return message.length > 200 ? `${message.slice(0, 200)}…` : message
  } catch {
    // 不是 JSON，直接用原文
  }
  return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw
}

function networkReason(error: unknown, timeoutMs: number): string {
  const err = error as { message?: string; cause?: { code?: string; message?: string } }
  const code = err.cause?.code ?? ''
  if (code === 'ECONNREFUSED') return '连接被拒绝，服务未启动'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败'
  if (code === 'ECONNRESET') return '连接被重置'
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '网络不可达'
  const message = err.message ?? String(error)
  if (/abort/iu.test(message)) return `请求超时（${Math.round(timeoutMs / 1000)} 秒）`
  return err.cause?.message || message
}

interface ChatProbeOptions {
  url: string
  headers: Record<string, string>
  modelId: string
  /** 不传则不写 reasoning_effort（基线请求） */
  effort?: string
  timeoutMs: number
}

async function probeChat(options: ChatProbeOptions): Promise<{
  ok: boolean
  status?: number
  latencyMs?: number
  error?: string
}> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  const started = Date.now()
  const body: Record<string, unknown> = {
    model: options.modelId,
    messages: [{ role: 'user', content: 'ping' }],
    // 只回几个 token：够判定「接受/拒绝」，又不至于真的跑一轮完整推理
    max_tokens: 16,
    stream: false
  }
  if (options.effort !== undefined) body.reasoning_effort = options.effort
  try {
    const response = await fetch(options.url, {
      method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body)
    })
    const latencyMs = Date.now() - started
    const text = await response.text().catch(() => '')
    if (response.ok) return { ok: true, status: response.status, latencyMs }
    return { ok: false, status: response.status, latencyMs, error: readErrorMessage(text, response.status) }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: networkReason(error, options.timeoutMs)
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 探测模型实际接受哪些思考等级。
 *
 * 为什么不能「让模型自己报」：模型不知道自己这个部署上配了什么 reasoning_effort 取值，
 * 自我描述只会瞎猜。真正说了算的是服务端，所以只能拿一次极小请求去试——
 * 端点接受（2xx）就算可用，明确拒绝（4xx）就算不支持。
 */
export async function probeThinkingLevels(
  providerId: string,
  modelId: string,
  timeoutMs = 20_000
): Promise<ThinkingProbeReport> {
  const entry = await readProviderEntry(providerId)
  if (!entry) {
    return { ok: false, levels: [], error: 'models.json 中没有这个 provider' }
  }
  const model = (entry.models ?? []).find((item) => item.id === modelId)
  const baseUrl = String(model?.baseUrl ?? entry.baseUrl ?? '').trim()
  const api = String(model?.api ?? entry.api ?? '')
  if (!baseUrl) return { ok: false, levels: [], error: '未配置 Base URL' }
  if (api && api !== 'openai-completions' && api !== 'openai-responses') {
    return {
      ok: false,
      levels: [],
      error: `暂不支持探测 ${api} 类型的思考等级（只有 OpenAI 兼容接口有 reasoning_effort）`
    }
  }
  // 走 chat template 预算的模型，pi 发的是 chat_template_kwargs 而不是 reasoning_effort，
  // 拿 reasoning_effort 去试只会得出无关结论
  const compat = model?.compat as { thinkingFormat?: string } | undefined
  if (compat?.thinkingFormat === 'chat-template' || compat?.thinkingFormat === 'qwen-chat-template') {
    return {
      ok: false,
      levels: [],
      error: `该模型按 chat template 传思考预算（thinkingFormat: ${compat.thinkingFormat}），reasoning_effort 不生效，探测没有意义`
    }
  }

  const key = resolveSecret(String(model?.apiKey ?? entry.apiKey ?? ''))
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (key) headers.Authorization = `Bearer ${key}`
  const url = chatCompletionsUrl(baseUrl)

  // 先来一发不带的：连不上、模型不存在、鉴权失败都该在这里暴露，而不是被算成「不支持某档」
  const baseline = await probeChat({ url, headers, modelId, timeoutMs })
  if (!baseline.ok) {
    return {
      ok: false,
      baseline,
      levels: [],
      error: baseline.error ? `基线请求就失败了：${baseline.error}` : '基线请求失败'
    }
  }

  const levels: ThinkingLevelProbe[] = []
  for (const level of PROBE_LEVELS) {
    const result = await probeChat({ url, headers, modelId, effort: level, timeoutMs })
    const status = result.status
    const verdict: ThinkingLevelProbe['verdict'] = result.ok
      ? 'accepted'
      : status !== undefined && status >= 400 && status < 500
        ? 'rejected'
        : 'unknown'
    levels.push({
      level,
      value: level,
      verdict,
      status,
      latencyMs: result.latencyMs,
      error: result.error
    })
    // 端点整片不可用了（5xx / 超时），后面的档位只会一个个超时，没必要继续耗
    if (verdict === 'unknown' && result.error && /超时|被拒绝|不可达|解析失败/iu.test(result.error)) break
  }

  return { ok: true, baseline, levels }
}
