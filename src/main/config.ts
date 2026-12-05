import { readFile } from 'node:fs/promises'
import type {
  LocalServiceConfig,
  ModelCost,
  ModelImageLimits,
  ModelInfo,
  ModelSampling,
  PiInfo,
  ProviderConfig
} from '@shared/types'
import { piAgentDir, piModelsFile, piSessionsDir, piSettingsFile } from './paths'
import { readCompactionDefaults, readCompactionOverrides } from './piCompaction'
import { piExec, piVersion } from './piManager'
import { getSettings } from './store'

interface ModelsFile {
  providers?: Record<string, {
    name?: string
    baseUrl?: string
    api?: string
    apiKey?: string
    models?: Array<{
      id?: string
      name?: string
      reasoning?: boolean
      input?: string[]
      contextWindow?: number
      maxTokens?: number
      cost?: Partial<ModelCost>
      samplingParams?: Record<string, unknown>
      inputLimits?: { images?: { resize?: Record<string, unknown> } }
      thinkingLevelMap?: Record<string, unknown>
    }>
  }>
}

export async function getPiInfo(command: string): Promise<PiInfo> {
  const version = await piVersion(command)
  let defaultProvider: string | undefined
  let defaultModel: string | undefined
  try {
    const settings = JSON.parse(await readFile(piSettingsFile(), 'utf8')) as {
      defaultProvider?: string
      defaultModel?: string
    }
    defaultProvider = settings.defaultProvider
    defaultModel = settings.defaultModel
  } catch {
    // settings.json 不存在时仍可展示运行信息
  }
  return {
    command,
    version,
    configDir: piAgentDir(),
    sessionDir: piSessionsDir(),
    modelsFile: piModelsFile(),
    settingsFile: piSettingsFile(),
    reachable: !version.startsWith('unavailable'),
    defaultProvider,
    defaultModel,
    compaction: await readCompactionDefaults()
  }
}

async function listModelsTable(command: string): Promise<Array<{ provider: string; id: string; context: string; maxOut: string; thinking: boolean; images: boolean }>> {
  try {
    const stdout = await piExec(command, ['--list-models'], { timeout: 20_000 })
    const rows: Array<{ provider: string; id: string; context: string; maxOut: string; thinking: boolean; images: boolean }> = []
    for (const line of stdout.split(/\r?\n/u)) {
      const match = line.match(/^(\S+)\s{2,}(\S+)\s{2,}(\S+)\s+(\S+)\s+(yes|no)\s+(yes|no)\s*$/u)
      if (match) {
        rows.push({
          provider: match[1],
          id: match[2],
          context: match[3],
          maxOut: match[4],
          thinking: match[5] === 'yes',
          images: match[6] === 'yes'
        })
      }
    }
    return rows
  } catch {
    return []
  }
}

function parseCompactNumber(value: string): number {
  const match = value.trim().match(/^([\d.]+)\s*([KM])?$/iu)
  if (!match) return 0
  const n = Number(match[1])
  const unit = match[2]?.toUpperCase()
  return unit === 'K' ? Math.round(n * 1000) : unit === 'M' ? Math.round(n * 1_000_000) : Math.round(n)
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** models.json 的 samplingParams 是自由对象，界面只暴露常用的四项 */
function readSampling(params?: Record<string, unknown>): ModelSampling | undefined {
  if (!params || typeof params !== 'object') return undefined
  const sampling: ModelSampling = {}
  if (typeof params.temperature === 'number') sampling.temperature = params.temperature
  if (typeof params.top_p === 'number') sampling.topP = params.top_p
  if (typeof params.top_k === 'number') sampling.topK = params.top_k
  if (typeof params.min_p === 'number') sampling.minP = params.min_p
  return Object.keys(sampling).length > 0 ? sampling : undefined
}

function readImageLimits(resize?: Record<string, unknown>): ModelImageLimits | undefined {
  if (!resize || typeof resize !== 'object') return undefined
  const limits: ModelImageLimits = {}
  const maxWidth = positiveNumber(resize.maxWidth)
  const maxHeight = positiveNumber(resize.maxHeight)
  const maxBytes = positiveNumber(resize.maxBytes)
  const jpegQuality = positiveNumber(resize.jpegQuality)
  if (maxWidth !== undefined) limits.maxWidth = maxWidth
  if (maxHeight !== undefined) limits.maxHeight = maxHeight
  if (maxBytes !== undefined) limits.maxBytes = maxBytes
  if (jpegQuality !== undefined) limits.jpegQuality = jpegQuality
  return Object.keys(limits).length > 0 ? limits : undefined
}

/** thinkingLevelMap：字符串值 = 该等级映射到的 provider 取值，null = 该等级不受支持（界面要能看见，才能改/取消） */
export function readThinkingLevelMap(map?: Record<string, unknown>): Record<string, string | null> | undefined {
  if (!map || typeof map !== 'object') return undefined
  const levels: Record<string, string | null> = {}
  for (const [level, value] of Object.entries(map)) {
    if (value === null) levels[level] = null
    else if (typeof value === 'string' && value.trim()) levels[level] = value.trim()
  }
  return Object.keys(levels).length > 0 ? levels : undefined
}

export async function getProviders(command: string): Promise<ProviderConfig[]> {
  let file: ModelsFile = {}
  try {
    file = JSON.parse(await readFile(piModelsFile(), 'utf8')) as ModelsFile
  } catch {
    file = {}
  }
  const configured = file.providers ?? {}
  const settings = await getSettings()
  const localServices: Record<string, LocalServiceConfig> = settings.localServices ?? {}
  const rows = await listModelsTable(command)
  const compactionOverrides = await readCompactionOverrides()
  const byProvider = new Map<string, ProviderConfig>()

  for (const [id, config] of Object.entries(configured)) {
    byProvider.set(id, {
      id,
      name: config.name,
      baseUrl: config.baseUrl ?? '',
      api: config.api ?? '',
      hasApiKey: Boolean(config.apiKey?.trim()),
      fromFile: true,
      local: localServices[id],
      models: (config.models ?? []).filter((model) => model.id).map((model) => ({
        key: `${id}/${model.id ?? ''}`,
        id: model.id ?? '',
        name: model.name ?? model.id ?? '',
        provider: id,
        api: config.api ?? '',
        reasoning: Boolean(model.reasoning),
        contextWindow: model.contextWindow ?? 0,
        maxTokens: model.maxTokens ?? 0,
        input: model.input ?? ['text'],
        fromFile: true,
        sampling: readSampling(model.samplingParams),
        imageLimits: readImageLimits(model.inputLimits?.images?.resize),
        thinkingLevelMap: readThinkingLevelMap(model.thinkingLevelMap),
        compaction: compactionOverrides[`${id}/${model.id ?? ''}`],
        cost: {
          input: model.cost?.input ?? 0,
          output: model.cost?.output ?? 0,
          cacheRead: model.cost?.cacheRead ?? 0,
          cacheWrite: model.cost?.cacheWrite ?? 0
        }
      }))
    })
  }

  for (const row of rows) {
    let provider = byProvider.get(row.provider)
    if (!provider) {
      provider = {
        id: row.provider,
        baseUrl: '',
        api: '',
        hasApiKey: false,
        fromFile: false,
        models: []
      }
      byProvider.set(row.provider, provider)
    }
    if (!provider.models.some((m) => m.id === row.id)) {
      provider.models.push({
        key: `${row.provider}/${row.id}`,
        id: row.id,
        name: row.id,
        provider: row.provider,
        api: provider.api,
        reasoning: row.thinking,
        contextWindow: parseCompactNumber(row.context),
        maxTokens: parseCompactNumber(row.maxOut),
        input: row.images ? ['text', 'image'] : ['text'],
        fromFile: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      })
    }
  }

  return [...byProvider.values()]
    .filter((p) => p.fromFile || p.models.length > 0)
    .sort((a, b) => {
      // models.json 中自定义的 provider 排在前面，方便管理本地与自建服务
      if (a.fromFile !== b.fromFile) return a.fromFile ? -1 : 1
      return a.id.localeCompare(b.id)
    })
}
