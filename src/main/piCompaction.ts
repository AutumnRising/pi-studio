import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { ModelCompactionOverride } from '@shared/types'
import { piSettingsFile } from './paths'
import { readJson, writeJson } from './store'

/**
 * pi 的自动压缩配置存在 `~/.pi/agent/settings.json`（或项目级 `.pi/settings.json`）：
 *
 * ```json
 * { "compaction": { "enabled": true, "reserveTokens": 16384, "keepRecentTokens": 20000,
 *                   "modelOverrides": { "provider/model": { "reserveTokens": 600000 } } } }
 * ```
 *
 * Pi Studio 只维护其中的 `compaction.modelOverrides`，其余字段原样保留。
 * pi 要求这些值是非负安全整数，非法值会直接抛错，所以写前统一收紧。
 */

const DEFAULT_RESERVE = 16_384
const DEFAULT_KEEP = 20_000

interface RawCompaction {
  enabled?: boolean
  reserveTokens?: number
  keepRecentTokens?: number
  modelOverrides?: Record<string, unknown>
  [key: string]: unknown
}

interface RawSettings {
  compaction?: RawCompaction
  [key: string]: unknown
}

export interface CompactionDefaults {
  enabled: boolean
  reserveTokens: number
  keepRecentTokens: number
}

function tokenValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** `provider/modelId` —— pi 的覆盖键格式，模型 ID 里的斜杠需要保留 */
export function compactionKey(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

export async function readCompactionDefaults(): Promise<CompactionDefaults> {
  const raw = await readJson<RawSettings>(piSettingsFile(), {})
  const compaction = raw.compaction ?? {}
  return {
    enabled: compaction.enabled !== false,
    reserveTokens: tokenValue(compaction.reserveTokens) ?? DEFAULT_RESERVE,
    keepRecentTokens: tokenValue(compaction.keepRecentTokens) ?? DEFAULT_KEEP
  }
}

function normalizeFromRaw(value: unknown): ModelCompactionOverride | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  const reserveTokens = tokenValue(entry.reserveTokens)
  const keepRecentTokens = tokenValue(entry.keepRecentTokens)
  if (reserveTokens === undefined && keepRecentTokens === undefined) return null
  return {
    ...(reserveTokens === undefined ? {} : { reserveTokens }),
    ...(keepRecentTokens === undefined ? {} : { keepRecentTokens })
  }
}

/** 读取全部模型级覆盖，键为 `provider/modelId` */
export async function readCompactionOverrides(): Promise<Record<string, ModelCompactionOverride>> {
  const raw = await readJson<RawSettings>(piSettingsFile(), {})
  const overrides = raw.compaction?.modelOverrides ?? {}
  const out: Record<string, ModelCompactionOverride> = {}
  for (const [key, value] of Object.entries(overrides)) {
    const normalized = normalizeFromRaw(value)
    if (normalized) out[key] = normalized
  }
  return out
}

function normalizeOverride(input: ModelCompactionOverride | null | undefined): ModelCompactionOverride | null {
  if (!input) return null
  const next: ModelCompactionOverride = {}
  if (input.reserveTokens !== undefined && Number.isFinite(input.reserveTokens)) {
    const value = Math.floor(input.reserveTokens)
    if (value < 0) throw new Error('压缩余量不能为负数')
    next.reserveTokens = value
  }
  if (input.keepRecentTokens !== undefined && Number.isFinite(input.keepRecentTokens)) {
    const value = Math.floor(input.keepRecentTokens)
    if (value < 0) throw new Error('保留最近 tokens 不能为负数')
    next.keepRecentTokens = value
  }
  return Object.keys(next).length > 0 ? next : null
}

/**
 * 写前读取：只有文件不存在时才用空对象。
 * 解析失败直接报错，避免把用户原有的 settings.json 覆盖成只剩 compaction。
 */
async function readSettingsForWrite(): Promise<RawSettings> {
  const file = piSettingsFile()
  if (!existsSync(file)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    throw new Error('pi 的 settings.json 不是合法 JSON，已取消写入以免覆盖原有配置')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('pi 的 settings.json 结构异常，已取消写入')
  }
  return parsed as RawSettings
}

async function mutateOverrides(
  mutate: (overrides: Record<string, unknown>) => void
): Promise<void> {
  const raw = await readSettingsForWrite()
  const compaction: RawCompaction = { ...(raw.compaction ?? {}) }
  const overrides: Record<string, unknown> = { ...(compaction.modelOverrides ?? {}) }
  mutate(overrides)

  if (Object.keys(overrides).length > 0) compaction.modelOverrides = overrides
  else delete compaction.modelOverrides

  if (Object.keys(compaction).length > 0) raw.compaction = compaction
  else delete raw.compaction

  await writeJson(piSettingsFile(), raw)
}

/** 写入或清除单个模型的压缩覆盖；两项都为空时删除该键 */
export async function saveCompactionOverride(
  providerId: string,
  modelId: string,
  override: ModelCompactionOverride | null | undefined
): Promise<void> {
  const key = compactionKey(providerId, modelId)
  const normalized = normalizeOverride(override)
  const raw = await readSettingsForWrite()
  const current = normalizeFromRaw(raw.compaction?.modelOverrides?.[key])
  // 值没变就不重写 settings.json，避免无意义的文件改动
  if (JSON.stringify(current) === JSON.stringify(normalized)) return
  await mutateOverrides((overrides) => {
    if (normalized) overrides[key] = normalized
    else delete overrides[key]
  })
}

/** 删除某个 provider 下所有模型的覆盖（删除 provider 时用） */
export async function removeCompactionOverrides(providerId: string): Promise<void> {
  const prefix = `${providerId}/`
  const raw = await readSettingsForWrite()
  const keys = Object.keys(raw.compaction?.modelOverrides ?? {}).filter(
    (key) => key === providerId || key.startsWith(prefix)
  )
  if (keys.length === 0) return
  await mutateOverrides((overrides) => {
    for (const key of keys) delete overrides[key]
  })
}

/** 删除单个模型的覆盖（删除模型时用） */
export async function removeCompactionOverride(providerId: string, modelId: string): Promise<void> {
  const key = compactionKey(providerId, modelId)
  const raw = await readSettingsForWrite()
  if (!(key in (raw.compaction?.modelOverrides ?? {}))) return
  await mutateOverrides((overrides) => {
    delete overrides[key]
  })
}
