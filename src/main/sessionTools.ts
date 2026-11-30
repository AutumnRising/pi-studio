import { resolve } from 'node:path'
import type { SessionToolProfile, SessionToolSetRequest } from '@shared/types'
import { BUILTIN_TOOL_NAMES, baseEnabledTools } from './capabilities'
import { pathKey } from './paths'
import { getSettings, updateSettings } from './store'

/**
 * 会话级工具配置。
 *
 * 存储：Pi Studio 自己的 settings.json → sessionTools，键是规范化后的会话文件路径。
 * 语义：没有记录 = 跟随全局工具设置；记录只保存「打开」的会话，关闭时删除记录。
 * 生效：pi:start 时把目标集合换算成以 pi defaultTools 为基准的 `--tools +name,-name`，
 *       因此插件与 MCP 工具仍由能力开关控制，不会被会话配置误伤。
 */

/**
 * 会话配置键：先 resolve 成规范路径（同时消掉重复分隔符），
 * 再套用与主进程一致的 pathKey（Windows 下忽略大小写与斜杠方向）。
 */
export function sessionToolKey(sessionFile: string): string {
  return pathKey(resolve(sessionFile))
}

export async function getSessionToolProfile(sessionFile?: string): Promise<SessionToolProfile | undefined> {
  if (!sessionFile) return undefined
  const settings = await getSettings()
  return settings.sessionTools?.[sessionToolKey(sessionFile)]
}

export async function setSessionToolProfile(
  request: SessionToolSetRequest
): Promise<Record<string, SessionToolProfile>> {
  const file = typeof request?.sessionFile === 'string' ? request.sessionFile.trim() : ''
  if (!file) throw new Error('缺少会话文件路径')
  const key = sessionToolKey(file)
  const settings = await getSettings()
  const map: Record<string, SessionToolProfile> = { ...(settings.sessionTools ?? {}) }

  if (!request.enabled) {
    delete map[key]
  } else {
    // 只接受 pi 内置工具名，去重后按字母序保存，方便对比与排查
    const tools = [...new Set(request.tools ?? [])]
      .filter((name): name is string => typeof name === 'string' && BUILTIN_TOOL_NAMES.includes(name))
      .sort()
    map[key] = { enabled: true, tools, updatedAt: Date.now() }
  }

  const saved = await updateSettings({ sessionTools: map })
  return saved.sessionTools ?? {}
}

/** 删除会话记录后清理对应配置：files 精确匹配，dirs 按目录前缀匹配 */
export async function pruneSessionTools(options: { files?: string[]; dirs?: string[] }): Promise<void> {
  const settings = await getSettings()
  const map = settings.sessionTools ?? {}
  const keys = Object.keys(map)
  if (keys.length === 0) return

  const files = new Set((options.files ?? []).filter(Boolean).map(sessionToolKey))
  const dirs = (options.dirs ?? []).filter(Boolean).map(sessionToolKey)
  const next: Record<string, SessionToolProfile> = { ...map }
  let changed = false
  for (const key of keys) {
    const inDir = dirs.some((dir) => key === dir || key.startsWith(`${dir}/`))
    if (!files.has(key) && !inDir) continue
    delete next[key]
    changed = true
  }
  if (changed) await updateSettings({ sessionTools: next })
}

/**
 * 把会话配置换算成 pi 的启动参数。
 * 返回 null 表示该会话没有自定义配置，继续使用全局设置。
 * 空集合用 `--no-builtin-tools` 表达：只用 +/- 修正时无法从「基准为空」推出「全部关闭」。
 */
export async function resolveSessionToolArgs(
  projectPath: string | undefined,
  sessionFile?: string
): Promise<{ tools: string[]; noBuiltinTools: boolean } | null> {
  const profile = await getSessionToolProfile(sessionFile)
  if (!profile?.enabled) return null

  const target = new Set(profile.tools.filter((name) => BUILTIN_TOOL_NAMES.includes(name)))
  if (target.size === 0) return { tools: [], noBuiltinTools: true }

  const base = await baseEnabledTools(projectPath)
  const adds = [...target]
    .filter((name) => !base.has(name))
    .sort()
    .map((name) => `+${name}`)
  // 只撤销内置工具的默认值；pi defaultTools 里的自定义/插件工具保持原样
  const removes = [...base]
    .filter((name) => BUILTIN_TOOL_NAMES.includes(name) && !target.has(name))
    .sort()
    .map((name) => `-${name}`)

  return { tools: [...adds, ...removes], noBuiltinTools: false }
}
