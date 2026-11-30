/**
 * 输入框「/ 命令面板」的命令目录与使用记录。
 *
 * 这里只维护 pi / Pi Studio 真正能执行的命令元数据；
 * 具体执行逻辑在 `Composer.tsx` 的 runCommand 中按 name 分派。
 */

export type CommandGroup = 'session' | 'model' | 'view'

export interface CommandSpec {
  /** 命令名，不含前缀斜杠 */
  name: string
  /** 中文短标题 */
  title: string
  description: string
  /** 额外检索词（英文别名 / 中文关键词） */
  keywords: string[]
  /** CommandMenu 里的图标键 */
  icon: string
  group: CommandGroup
}

export interface CommandSection {
  id: string
  label: string
  items: CommandSpec[]
  /** 分组为空时展示的提示 */
  empty?: string
}

export const COMMANDS: CommandSpec[] = [
  {
    name: 'compact',
    title: '压缩上下文',
    description: '手动压缩当前会话上下文，腾出窗口继续对话',
    keywords: ['compact', 'context', '压缩', '上下文'],
    icon: 'sparkles',
    group: 'session'
  },
  {
    name: 'reload',
    title: '重新加载对话',
    description: '重启 pi 会话并重载技能、插件与 MCP 配置',
    keywords: ['reload', 'refresh', '重新加载', '刷新'],
    icon: 'refresh',
    group: 'session'
  },
  {
    name: 'new',
    title: '新建对话',
    description: '在当前项目里开启一个新的对话面板',
    keywords: ['new', 'chat', '新建', '新对话'],
    icon: 'plus',
    group: 'session'
  },
  {
    name: 'model',
    title: '切换模型',
    description: '打开模型选择器；也可直接输入 /model provider/id',
    keywords: ['model', 'provider', '模型'],
    icon: 'cpu',
    group: 'model'
  },
  {
    name: 'thinking',
    title: '思考等级',
    description: '调整推理强度（off / low / medium / high …）',
    keywords: ['thinking', 'reason', '思考', '推理'],
    icon: 'brain',
    group: 'model'
  },
  {
    name: 'session',
    title: '会话信息',
    description: '在右侧面板查看上下文占用与会话统计',
    keywords: ['session', 'stats', 'info', '统计', '上下文'],
    icon: 'gauge',
    group: 'view'
  },
  {
    name: 'copy',
    title: '复制最后回复',
    description: '把最近一条助手消息复制到剪贴板',
    keywords: ['copy', 'clipboard', '复制'],
    icon: 'copy',
    group: 'view'
  },
  {
    name: 'clear',
    title: '清空输入',
    description: '清空当前输入框里的内容',
    keywords: ['clear', 'reset', '清空'],
    icon: 'eraser',
    group: 'view'
  },
  {
    name: 'stop',
    title: '停止生成',
    description: '中断当前正在进行的回复',
    keywords: ['stop', 'abort', '停止', '中断'],
    icon: 'square',
    group: 'session'
  },
  {
    name: 'history',
    title: '历史记录',
    description: '打开历史页面查看全部会话与用量',
    keywords: ['history', '历史'],
    icon: 'history',
    group: 'view'
  },
  {
    name: 'capabilities',
    title: '能力中心',
    description: '管理技能、插件与 MCP 服务',
    keywords: ['capabilities', 'skill', 'plugin', 'mcp', '能力'],
    icon: 'package',
    group: 'view'
  },
  {
    name: 'context',
    title: '提示词设置',
    description: '查看并编辑 SYSTEM.md、APPEND_SYSTEM.md 与 AGENTS.md',
    keywords: ['context', 'prompt', 'system', 'agents', '提示词', '提示词设置', '上下文'],
    icon: 'file',
    group: 'view'
  },
  {
    name: 'shortcuts',
    title: '快捷键',
    description: '查看 Pi Studio 的全部键盘快捷键',
    keywords: ['shortcuts', 'keys', '快捷键'],
    icon: 'command',
    group: 'view'
  }
]

const BY_NAME = new Map(COMMANDS.map((command) => [command.name, command]))

/** 没有使用记录时，「常用命令」里先放这几条最高频的操作 */
const DEFAULT_FREQUENT = ['compact', 'reload', 'new', 'model']

export const COMMAND_GROUP_LABEL: Record<CommandGroup, string> = {
  session: '会话',
  model: '模型',
  view: '视图'
}

/* ------------------------------------------------------------------ */
/* 使用记录（localStorage，按需读取，不参与全局 store）                  */
/* ------------------------------------------------------------------ */

interface CommandUsageEntry {
  count: number
  lastUsed: number
}

type CommandUsage = Record<string, CommandUsageEntry>

const USAGE_KEY = 'pi-studio:command-usage'
const FREQUENT_LIMIT = 4
const RECENT_LIMIT = 4

function readUsage(): CommandUsage {
  try {
    const raw = localStorage.getItem(USAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: CommandUsage = {}
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!BY_NAME.has(name) || !value || typeof value !== 'object') continue
      const entry = value as Partial<CommandUsageEntry>
      out[name] = {
        count: typeof entry.count === 'number' && entry.count > 0 ? entry.count : 1,
        lastUsed: typeof entry.lastUsed === 'number' ? entry.lastUsed : 0
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeUsage(usage: CommandUsage): void {
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(usage))
  } catch {
    // 存储不可用时只影响「常用 / 近期」，不影响命令执行
  }
}

/** 记录一次命令执行，用于生成常用与近期列表 */
export function recordCommandUse(name: string): void {
  if (!BY_NAME.has(name)) return
  const usage = readUsage()
  const previous = usage[name]
  usage[name] = { count: (previous?.count ?? 0) + 1, lastUsed: Date.now() }
  writeUsage(usage)
}

export function commandUsageCount(): number {
  return Object.keys(readUsage()).length
}

/* ------------------------------------------------------------------ */
/* 列表构建                                                           */
/* ------------------------------------------------------------------ */

function recentCommands(usage: CommandUsage): CommandSpec[] {
  return Object.entries(usage)
    .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
    .map(([name]) => name)
    .filter((name) => BY_NAME.has(name))
    .slice(0, RECENT_LIMIT)
    .map((name) => BY_NAME.get(name)!)
}

/** 常用命令：按使用次数排序，不足时用默认高频命令补齐；已被「近期」占用的不重复出现 */
function frequentCommands(usage: CommandUsage, exclude: string[]): CommandSpec[] {
  const ranked = Object.entries(usage)
    .sort((a, b) => b[1].count - a[1].count || b[1].lastUsed - a[1].lastUsed)
    .map(([name]) => name)
  const names: string[] = []
  for (const name of [...ranked, ...DEFAULT_FREQUENT]) {
    if (names.length >= FREQUENT_LIMIT) break
    if (exclude.includes(name) || names.includes(name) || !BY_NAME.has(name)) continue
    names.push(name)
  }
  return names.map((name) => BY_NAME.get(name)!)
}

function matchScore(command: CommandSpec, query: string): number {
  const name = command.name.toLowerCase()
  if (name === query) return 100
  if (name.startsWith(query)) return 80
  if (name.includes(query)) return 60
  if (command.title.toLowerCase().includes(query)) return 50
  const keywords = command.keywords.map((keyword) => keyword.toLowerCase())
  if (keywords.some((keyword) => keyword.startsWith(query))) return 40
  if (keywords.some((keyword) => keyword.includes(query))) return 30
  if (command.description.toLowerCase().includes(query)) return 10
  return -1
}

/**
 * 生成命令面板的分段列表。
 * - query 为空：常用命令 / 近期命令 / 全部命令
 * - query 非空：按输入字母（或中文关键词）匹配的单段列表
 */
export function commandSections(query: string): CommandSection[] {
  const normalized = query.trim().toLowerCase()
  const usage = readUsage()

  if (normalized) {
    const items = COMMANDS.map((command) => ({ command, score: matchScore(command, normalized) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.command.name.localeCompare(b.command.name))
      .map((entry) => entry.command)
    return items.length ? [{ id: 'match', label: `匹配 “${query.trim()}”`, items }] : []
  }

  const recent = recentCommands(usage)
  const frequent = frequentCommands(
    usage,
    recent.map((command) => command.name)
  )
  const used = new Set([...frequent, ...recent].map((command) => command.name))
  const rest = COMMANDS.filter((command) => !used.has(command.name)).sort((a, b) => a.name.localeCompare(b.name))

  const sections: CommandSection[] = [{ id: 'frequent', label: '常用命令', items: frequent }]
  sections.push({
    id: 'recent',
    label: '近期命令',
    items: recent,
    empty: '执行过的命令会记录在这里'
  })
  sections.push({ id: 'all', label: '全部命令', items: rest })
  return sections
}

export function flattenSections(sections: CommandSection[]): CommandSpec[] {
  return sections.flatMap((section) => section.items)
}
