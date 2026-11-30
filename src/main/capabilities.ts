import { existsSync, type Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { shell } from 'electron'
import type {
  BuiltinToolInfo,
  CapabilityDeleteTarget,
  CapabilitySnapshot,
  CapabilityTarget,
  McpServerInfo,
  PluginInfo,
  SkillInfo
} from '@shared/types'
import { isPathInside, pathKey, piAgentDir, piMcpFile, piSettingsFile } from './paths'
import { getSettings, readJson, updateSettings, writeJson } from './store'

/**
 * pi 用 settings.json 里的 `skills` / `extensions` 数组做资源覆盖：
 * - `-path`：强制排除（优先级最高）
 * - `+path`：强制包含
 * - `!pattern`：按 glob 排除
 * 本模块把这些规则翻译成界面上的单个开关：关闭时写入 `-path`，
 * 开启时删除本目标的 `-/+` 精确覆盖（若仍被 `!glob` 排除则补一条 `+path`），
 * 从不改写用户原有的其它配置。
 */

const EXT_RE = /\.(ts|mts|cts|js|mjs|cjs)$/u

type RawSettings = Record<string, unknown>

const toPosix = (value: string): string => value.replace(/\\/gu, '/')

function globToRegExp(pattern: string): RegExp {
  const escaped = toPosix(pattern)
    .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    .replace(/\*\*/gu, '\u0000')
    .replace(/\*/gu, '[^/]*')
    .replace(/\?/gu, '[^/]')
    .replace(/\u0000/gu, '.*')
  return new RegExp(`^${escaped}$`, process.platform === 'win32' ? 'iu' : 'u')
}

function matchesOverride(target: string, pattern: string, baseDir: string): boolean {
  const pat = toPosix(pattern).trim()
  if (!pat) return false
  const rel = toPosix(relative(baseDir, target))
  if (!pat.includes('*') && !pat.includes('?')) {
    const abs = toPosix(resolve(pat))
    return pathKey(abs) === pathKey(target) || pat === rel || abs === toPosix(target)
  }
  const re = globToRegExp(pat)
  return re.test(toPosix(target)) || re.test(rel)
}

function stringEntries(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

/** 复刻 pi 的判定顺序：强制排除 > 强制包含 > glob 排除 > 默认启用 */
function enabledByOverrides(target: string, entries: unknown, baseDir: string): boolean {
  let forceExclude = false
  let forceInclude = false
  let excluded = false
  for (const entry of stringEntries(entries)) {
    const marker = entry[0]
    if (marker !== '-' && marker !== '+' && marker !== '!') continue
    if (!matchesOverride(target, entry.slice(1), baseDir)) continue
    if (marker === '-') forceExclude = true
    else if (marker === '+') forceInclude = true
    else excluded = true
  }
  if (forceExclude) return false
  if (forceInclude) return true
  return !excluded
}

function parseFrontmatter(raw: string): { name?: string; description?: string } {
  const match = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/u)
  if (!match) return {}
  const data: { name?: string; description?: string } = {}
  const lines = match[1].split(/\r?\n/u)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const m = line.match(/^(name|description):\s*(.*)$/u)
    if (!m) continue
    let value = m[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (!value) {
      const parts: string[] = []
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\S/u.test(lines[j])) break
        parts.push(lines[j].trim())
      }
      value = parts.join(' ').trim()
    }
    if (m[1] === 'name') data.name = value
    if (m[1] === 'description') data.description = value
  }
  return data
}

interface SettingsPair {
  user: RawSettings
  project: RawSettings | null
}

async function readSettingsPair(projectPath?: string): Promise<SettingsPair> {
  const user = await readJson<RawSettings>(piSettingsFile(), {})
  const project = projectPath ? await readJson<RawSettings>(join(projectPath, '.pi', 'settings.json'), {}) : null
  return { user, project: project && Object.keys(project).length > 0 ? project : null }
}

async function scanSkillDir(
  dir: string,
  scope: 'user' | 'project',
  overrides: unknown,
  baseDir: string
): Promise<SkillInfo[]> {
  const out: SkillInfo[] = []
  let entries: string[] = []
  try {
    entries = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return out
  }
  for (const name of entries) {
    const skillDir = join(dir, name)
    const file = join(skillDir, 'SKILL.md')
    try {
      const s = await stat(file)
      if (!s.isFile()) continue
      const raw = (await readFile(file, 'utf8')).slice(0, 12_000)
      const fm = parseFrontmatter(raw)
      out.push({
        name: fm.name || name,
        description:
          fm.description ||
          raw.replace(/^---[\s\S]*?---/u, '').trim().split(/\r?\n/u)[0]?.slice(0, 160) ||
          '',
        path: file,
        scope,
        dir: skillDir,
        enabled: enabledByOverrides(skillDir, overrides, baseDir)
      })
    } catch {
      // not a skill directory
    }
  }
  return out
}

export async function listSkills(projectPath?: string): Promise<SkillInfo[]> {
  const { user, project } = await readSettingsPair(projectPath)
  const seen = new Set<string>()
  const all: SkillInfo[] = []
  const add = (items: SkillInfo[]): void => {
    for (const item of items) {
      const key = `${item.scope}:${item.name}`
      if (seen.has(key)) continue
      seen.add(key)
      all.push(item)
    }
  }
  add(await scanSkillDir(join(piAgentDir(), 'skills'), 'user', user.skills, piAgentDir()))
  add(await scanSkillDir(join(homedir(), '.agents', 'skills'), 'user', user.skills, join(homedir(), '.agents')))
  if (projectPath) {
    add(
      await scanSkillDir(
        join(projectPath, '.pi', 'skills'),
        'project',
        project?.skills,
        join(projectPath, '.pi')
      )
    )
    add(
      await scanSkillDir(
        join(projectPath, '.agents', 'skills'),
        'project',
        project?.skills,
        join(projectPath, '.agents')
      )
    )
  }
  return all.sort((a, b) => a.name.localeCompare(b.name))
}

function leadingDescription(raw: string): string | undefined {
  const head = raw.replace(/^\uFEFF/u, '').slice(0, 4000)
  const block = head.match(/^\s*\/\*\*?([\s\S]*?)\*\//u)
  if (block) {
    const lines = block[1]
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*\*+\s?/u, '').trim())
      .filter((line) => line && !line.startsWith('@') && !line.startsWith('eslint'))
    if (lines.length > 0) return lines.join(' ').slice(0, 180)
  }
  const lineComment = head.match(/^\s*\/\/\s*(.+)$/mu)
  if (lineComment) return lineComment[1].trim().slice(0, 180)
  return undefined
}

async function scanExtensionDir(
  dir: string,
  scope: 'user' | 'project',
  overrides: unknown,
  baseDir: string
): Promise<PluginInfo[]> {
  const out: PluginInfo[] = []
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    let pluginPath: string | undefined
    let name = entry.name
    if (entry.isFile() && EXT_RE.test(entry.name)) {
      // pi 的资源条目就是扩展文件本身
      pluginPath = join(dir, entry.name)
      name = entry.name.slice(0, -extname(entry.name).length)
    } else if (entry.isDirectory()) {
      // 目录扩展在 pi 里登记的是入口文件（index.ts / index.js），
      // 因此开关也必须写到入口文件路径上，写目录不会被匹配。
      pluginPath = ['index.ts', 'index.mts', 'index.js', 'index.mjs']
        .map((file) => join(dir, entry.name, file))
        .find((file) => existsSync(file))
    }
    if (!pluginPath) continue
    let description: string | undefined
    try {
      description = leadingDescription(await readFile(pluginPath, 'utf8'))
    } catch {
      description = undefined
    }
    out.push({
      name,
      description,
      path: pluginPath,
      dir: entry.isDirectory() ? join(dir, entry.name) : undefined,
      scope,
      enabled: enabledByOverrides(pluginPath, overrides, baseDir)
    })
  }
  return out
}

export async function listPlugins(projectPath?: string): Promise<PluginInfo[]> {
  const { user, project } = await readSettingsPair(projectPath)
  const all: PluginInfo[] = []
  all.push(...(await scanExtensionDir(join(piAgentDir(), 'extensions'), 'user', user.extensions, piAgentDir())))
  if (projectPath) {
    all.push(
      ...(await scanExtensionDir(
        join(projectPath, '.pi', 'extensions'),
        'project',
        project?.extensions,
        join(projectPath, '.pi')
      ))
    )
  }
  return all.sort((a, b) => a.name.localeCompare(b.name))
}

interface McpEntry {
  name: string
  scope: 'user' | 'project'
  command?: string
  url?: string
  enabled: boolean
}

async function readMcpFile(file: string): Promise<Record<string, Record<string, unknown>>> {
  const data = await readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(file, {})
  return data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {}
}

function describeCommand(config: Record<string, unknown>): string | undefined {
  const command = typeof config.command === 'string' ? config.command : undefined
  if (!command) return undefined
  const args = Array.isArray(config.args) ? config.args.map((arg) => String(arg)) : []
  return [command, ...args].join(' ')
}

export async function listMcp(projectPath?: string): Promise<McpServerInfo[]> {
  const userServers = await readMcpFile(piMcpFile())
  const projectServers = projectPath ? await readMcpFile(join(projectPath, '.pi', 'mcp.json')) : {}
  const merged = new Map<string, McpEntry>()

  for (const [name, config] of Object.entries(userServers)) {
    merged.set(name, {
      name,
      scope: 'user',
      command: describeCommand(config),
      url: typeof config.url === 'string' ? config.url : undefined,
      enabled: config.enabled !== false
    })
  }

  for (const [name, config] of Object.entries(projectServers)) {
    const existing = merged.get(name)
    const definesServer = Boolean(config.command || config.url || config.type)
    if (definesServer || !existing) {
      merged.set(name, {
        name,
        scope: 'project',
        command: describeCommand(config) ?? existing?.command,
        url: (typeof config.url === 'string' ? config.url : undefined) ?? existing?.url,
        enabled: config.enabled !== false
      })
    } else {
      // 项目条目只覆盖 enabled 等字段，工具仍在用户级定义
      merged.set(name, {
        ...existing,
        scope: 'project',
        enabled: config.enabled !== false
      })
    }
  }

  return [...merged.values()]
    .map((entry) => ({
      name: entry.name,
      scope: entry.scope,
      command: entry.command,
      url: entry.url,
      enabled: entry.enabled
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * pi 真正自带的内置工具只有 8 个（read/bash/powershell/edit/write/grep/find/ls），
 * 另有 2 个由内置扩展注册、默认关闭的工具。
 * 联网、抓取、任务清单、子代理等工具 pi 并不提供，只会来自插件或 MCP 服务。
 */
const BUILTIN_TOOLS: Omit<BuiltinToolInfo, 'defaultEnabled' | 'enabled'>[] = [
  { name: 'read', description: '读取文本文件与图片，可指定起始行与行数上限。', tag: '文件', source: 'builtin' },
  { name: 'write', description: '创建或覆盖文件。', tag: '文件', source: 'builtin' },
  { name: 'edit', description: '按精确文本替换修改文件，支持同一文件的多处编辑。', tag: '文件', source: 'builtin' },
  { name: 'bash', description: '在项目目录执行 shell 命令，返回 stdout/stderr 与退出码。', tag: '运行时', source: 'builtin' },
  { name: 'powershell', description: '在 PowerShell 中执行命令（Windows 场景）。', tag: '运行时', source: 'builtin' },
  { name: 'grep', description: '按正则或字面量搜索文件内容，可用 glob 过滤文件。', tag: '检索', source: 'builtin' },
  { name: 'find', description: '按 glob 模式查找文件。', tag: '检索', source: 'builtin' },
  { name: 'ls', description: '列出目录内容与条目数量。', tag: '检索', source: 'builtin' },
  { name: 'codemode', description: '在脚本中批量调用工具；由内置扩展注册，默认关闭。', tag: '扩展', source: 'extension' },
  { name: 'tool_search', description: '按需检索并临时声明更多工具；由内置扩展注册，默认关闭。', tag: '扩展', source: 'extension' }
]

const DEFAULT_TOOL_NAMES = ['read', 'bash', 'edit', 'write']

/** pi 内置工具与内置扩展工具的完整名单（同时作为开关的取值校验） */
export const BUILTIN_TOOL_NAMES = BUILTIN_TOOLS.map((tool) => tool.name)

/**
 * 复刻 pi 的 defaultTools 解析：
 * - 纯名字替换默认集合，空数组表示关闭全部内置工具
 * - 只有 +/- 时在继承的集合上叠加
 * - 同一列表里纯名字先构成选择，再按顺序应用 +/-
 * - 项目级设置叠加在用户级之上（pi 信任项目后才生效）
 */
function resolveEnabledTools(layers: unknown[]): Set<string> {
  let selected = new Set<string>(DEFAULT_TOOL_NAMES)
  for (const value of layers) {
    if (!Array.isArray(value)) continue
    const entries = stringEntries(value)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
    if (entries.length === 0) {
      selected = new Set()
      continue
    }
    const plain = entries.filter((entry) => entry[0] !== '+' && entry[0] !== '-')
    if (plain.length > 0) selected = new Set(plain)
    for (const entry of entries) {
      const marker = entry[0]
      if (marker !== '+' && marker !== '-') continue
      const name = entry.slice(1).trim()
      if (!name) continue
      if (marker === '+') selected.add(name)
      else selected.delete(name)
    }
  }
  return selected
}

/** pi 自身解析出的工具集（用户级 + 项目级 defaultTools），不含 Pi Studio 的逐项开关 */
export async function baseEnabledTools(projectPath?: string): Promise<Set<string>> {
  const { user, project } = await readSettingsPair(projectPath)
  return resolveEnabledTools([user.defaultTools, project?.defaultTools])
}

export async function listBuiltinTools(projectPath?: string): Promise<BuiltinToolInfo[]> {
  const base = await baseEnabledTools(projectPath)
  const settings = await getSettings()
  const overrides = settings.toolOverrides ?? {}
  return BUILTIN_TOOLS.map((tool) => ({
    ...tool,
    defaultEnabled: DEFAULT_TOOL_NAMES.includes(tool.name),
    enabled: overrides[tool.name] ?? base.has(tool.name)
  }))
}

/**
 * 单个内置工具开关。
 * 不修改 pi 的 defaultTools，而是把偏差存到 Pi Studio 设置里，
 * 启动 pi 时以 `--tools +name,-name` 叠加在 pi 已解析的选择上。
 * 新状态与 pi 自身解析结果一致时删除覆盖项，避免留下多余参数。
 */
export async function setToolEnabled(
  name: string,
  enabled: boolean,
  projectPath?: string
): Promise<CapabilitySnapshot> {
  if (!BUILTIN_TOOL_NAMES.includes(name)) throw new Error(`未知的内置工具：${name}`)
  const base = await baseEnabledTools(projectPath)
  const settings = await getSettings()
  const overrides = { ...(settings.toolOverrides ?? {}) }
  if (enabled === base.has(name)) delete overrides[name]
  else overrides[name] = enabled
  await updateSettings({ toolOverrides: overrides })
  return listCapabilities(projectPath)
}

export async function listCapabilities(projectPath?: string): Promise<CapabilitySnapshot> {
  const [skills, plugins, mcp, tools] = await Promise.all([
    listSkills(projectPath),
    listPlugins(projectPath),
    listMcp(projectPath),
    listBuiltinTools(projectPath)
  ])
  return { skills, plugins, mcp, tools }
}

function settingsFileFor(scope: 'user' | 'project', projectPath?: string): string {
  if (scope === 'project') {
    if (!projectPath) throw new Error('项目级开关需要先选中一个项目')
    return join(projectPath, '.pi', 'settings.json')
  }
  return piSettingsFile()
}

function withoutExactOverrides(entries: string[], target: string, baseDir: string): string[] {
  // 只清理本目标的 -/+ 精确覆盖，保留用户自己写的 !glob 规则
  return entries.filter((entry) => {
    const marker = entry[0]
    if (marker !== '-' && marker !== '+') return true
    return !matchesOverride(target, entry.slice(1), baseDir)
  })
}

async function setResourceOverride(
  key: 'skills' | 'extensions',
  target: string,
  baseDir: string,
  scope: 'user' | 'project',
  enabled: boolean,
  projectPath?: string
): Promise<void> {
  const file = settingsFileFor(scope, projectPath)
  const raw = await readJson<RawSettings>(file, {})
  const current = raw[key]
  if (current !== undefined && !Array.isArray(current)) {
    // pi 仍兼容旧版 skills 对象写法，这里不能直接覆盖用户的字段
    throw new Error(`${key} 配置不是数组，暂不支持自动开关`)
  }
  const entries = withoutExactOverrides(stringEntries(current), target, baseDir)
  if (!enabled) entries.push(`-${toPosix(target)}`)
  // 用户可能用 !glob 排除了该技能/插件，此时用 +path 强制包含
  else if (!enabledByOverrides(target, entries, baseDir)) entries.push(`+${toPosix(target)}`)
  const next: RawSettings = { ...raw }
  if (entries.length > 0) next[key] = entries
  else delete next[key]
  await writeJson(file, next)
}

async function setSkillEnabled(target: CapabilityTarget, projectPath?: string): Promise<void> {
  const baseDir =
    target.scope === 'project' && projectPath
      ? target.id.includes(`${join(projectPath, '.agents')}`)
        ? join(projectPath, '.agents')
        : join(projectPath, '.pi')
      : target.id.includes(join(homedir(), '.agents'))
        ? join(homedir(), '.agents')
        : piAgentDir()
  await setResourceOverride('skills', target.id, baseDir, target.scope, target.enabled, projectPath)
}

async function setPluginEnabled(target: CapabilityTarget, projectPath?: string): Promise<void> {
  const baseDir =
    target.scope === 'project' && projectPath ? join(projectPath, '.pi') : piAgentDir()
  await setResourceOverride('extensions', target.id, baseDir, target.scope, target.enabled, projectPath)
}

async function setMcpEnabled(target: CapabilityTarget, projectPath?: string): Promise<void> {
  const file = target.scope === 'project' && projectPath ? join(projectPath, '.pi', 'mcp.json') : piMcpFile()
  const raw = await readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(file, {})
  const servers = raw.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : {}
  const current = servers[target.id]
  if (!current) {
    throw new Error(`找不到 MCP 服务「${target.id}」，请先点「重新扫描」`)
  }
  servers[target.id] = { ...current, enabled: target.enabled }
  await writeJson(file, { ...raw, mcpServers: servers })
}

export async function setCapabilityEnabled(
  target: CapabilityTarget,
  projectPath?: string
): Promise<CapabilitySnapshot> {
  if (target.kind === 'skill') await setSkillEnabled(target, projectPath)
  else if (target.kind === 'plugin') await setPluginEnabled(target, projectPath)
  else await setMcpEnabled(target, projectPath)
  return listCapabilities(projectPath)
}

/** 可删除的技能 / 插件根目录；只接受这些目录内部的目标，避免传入任意路径 */
function capabilityRoots(
  kind: 'skill' | 'plugin',
  scope: 'user' | 'project',
  projectPath?: string
): string[] {
  if (kind === 'skill') {
    if (scope === 'project') {
      if (!projectPath) throw new Error('项目级技能需要先选中一个项目')
      return [join(projectPath, '.pi', 'skills'), join(projectPath, '.agents', 'skills')]
    }
    return [join(piAgentDir(), 'skills'), join(homedir(), '.agents', 'skills')]
  }
  if (scope === 'project') {
    if (!projectPath) throw new Error('项目级插件需要先选中一个项目')
    return [join(projectPath, '.pi', 'extensions')]
  }
  return [join(piAgentDir(), 'extensions')]
}

/** 找到目标所属的能力根目录（目标必须位于根目录内部，且不能等于根目录本身） */
function matchCapabilityRoot(target: string, roots: string[]): string | null {
  const abs = resolve(target)
  for (const root of roots) {
    const base = resolve(root)
    if (pathKey(abs) === pathKey(base)) continue
    if (isPathInside(abs, base)) return base
  }
  return null
}

/** 删除后清理 settings.json 中指向该目标的 -/+ 覆盖项，避免留下失效配置 */
async function cleanupResourceOverrides(
  key: 'skills' | 'extensions',
  targets: string[],
  baseDir: string,
  scope: 'user' | 'project',
  projectPath?: string
): Promise<void> {
  try {
    const file = settingsFileFor(scope, projectPath)
    const raw = await readJson<RawSettings>(file, {})
    const current = raw[key]
    if (!Array.isArray(current)) return
    const before = stringEntries(current)
    let entries = before
    for (const target of targets) entries = withoutExactOverrides(entries, target, baseDir)
    if (entries.length === before.length) return
    const next: RawSettings = { ...raw }
    if (entries.length > 0) next[key] = entries
    else delete next[key]
    await writeJson(file, next)
  } catch {
    // 覆盖项清理失败不影响删除本身
  }
}

async function deleteSkill(target: CapabilityDeleteTarget, projectPath?: string): Promise<void> {
  const dir = resolve(target.id)
  const root = matchCapabilityRoot(dir, capabilityRoots('skill', target.scope, projectPath))
  if (!root) throw new Error('该技能目录不在可删除的技能目录内')
  if (pathKey(dirname(dir)) !== pathKey(root)) throw new Error('只支持删除技能根目录下的单个技能')
  if (!existsSync(join(dir, 'SKILL.md'))) throw new Error('该技能目录中没有 SKILL.md，已拒绝删除')
  await shell.trashItem(dir)
  // skills 的覆盖项以技能目录为匹配目标，baseDir 是 skills 目录的上一级
  await cleanupResourceOverrides('skills', [dir], dirname(root), target.scope, projectPath)
}

async function deletePlugin(target: CapabilityDeleteTarget, projectPath?: string): Promise<void> {
  const entryPath = resolve(target.id)
  const root = matchCapabilityRoot(entryPath, capabilityRoots('plugin', target.scope, projectPath))
  if (!root) throw new Error('该插件不在可删除的插件目录内')
  // 目录型扩展在扫描结果里登记的是入口文件，删除时应回收整个目录
  const parent = dirname(entryPath)
  const isDirEntry =
    /^index\.(?:ts|mts|cts|js|mjs|cjs)$/iu.test(basename(entryPath)) && pathKey(dirname(parent)) === pathKey(root)
  const targetPath = isDirEntry ? parent : entryPath
  if (pathKey(targetPath) === pathKey(root)) throw new Error('不能删除插件根目录本身')
  await shell.trashItem(targetPath)
  await cleanupResourceOverrides('extensions', [entryPath, targetPath], dirname(root), target.scope, projectPath)
}

async function deleteMcp(target: CapabilityDeleteTarget, projectPath?: string): Promise<void> {
  if (target.scope === 'project' && !projectPath) throw new Error('项目级 MCP 需要先选中一个项目')
  const file = target.scope === 'project' ? join(projectPath!, '.pi', 'mcp.json') : piMcpFile()
  const raw = await readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(file, {})
  const servers = raw.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : {}
  if (!servers[target.id]) {
    throw new Error(`找不到 MCP 服务「${target.id}」，请先点「重新扫描」`)
  }
  delete servers[target.id]
  await writeJson(file, { ...raw, mcpServers: servers })
}

/**
 * 删除单个能力：
 * - 技能：整个技能目录移入系统回收站（必须是技能根目录的直接子目录且含 SKILL.md）
 * - 插件：单文件扩展删除文件，目录扩展删除整个目录
 * - MCP：只从对应作用域的 mcp.json 中移除条目，不改动其它配置
 */
export async function deleteCapability(
  target: CapabilityDeleteTarget,
  projectPath?: string
): Promise<CapabilitySnapshot> {
  if (target.kind === 'skill') await deleteSkill(target, projectPath)
  else if (target.kind === 'plugin') await deletePlugin(target, projectPath)
  else await deleteMcp(target, projectPath)
  return listCapabilities(projectPath)
}
