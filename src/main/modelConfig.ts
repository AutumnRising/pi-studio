import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import type {
  LocalServiceConfig,
  ModelCost,
  ModelDraft,
  ModelImageLimits,
  ModelSampling,
  ProviderDraft,
  ProviderProbe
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
 * 界面只编辑 xhigh / max，其余等级保持原样；显式写成 null 的等级（表示不支持）也保留，
 * 避免读给界面时被剔除后再写回就丢了。
 */
function applyThinkingLevelMap(entry: RawModel, current: RawModel, map?: Record<string, string>): void {
  const levels: Record<string, unknown> = {}
  const existing = current.thinkingLevelMap
  if (existing && typeof existing === 'object') {
    for (const [level, value] of Object.entries(existing)) {
      if (value === null) levels[level] = null
    }
  }
  for (const [level, value] of Object.entries(map ?? {})) {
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

function resolveSecret(value?: string): string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  if (raw.startsWith('!')) return undefined
  const env = raw.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u)
  if (env) return process.env[env[1]]
  return raw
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
