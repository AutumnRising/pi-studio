export function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`
  return String(Math.round(value))
}

export function formatCost(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '¥0'
  if (value < 0.01) return `¥${value.toFixed(4)}`
  if (value < 1) return `¥${value.toFixed(3)}`
  return `¥${value.toFixed(2)}`
}

export function timeAgo(ts: number): string {
  if (!ts) return ''
  const delta = Date.now() - ts
  const min = Math.floor(delta / 60_000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/**
 * 路径比较键：统一分隔符、去掉末尾斜杠，Windows 下忽略大小写。
 * 与主进程 `paths.ts` 的 pathKey 保持一致，用于把会话 cwd 归到项目下。
 */
export function pathKey(input: string): string {
  let path = input.replace(/\\/gu, '/')
  if (path.length > 1) path = path.replace(/\/+$/u, '')
  const isWindows = typeof navigator !== 'undefined' && /Windows/iu.test(navigator.userAgent)
  return isWindows ? path.toLowerCase() : path
}

export function shortPath(path: string, max = 42): string {
  if (path.length <= max) return path
  const parts = path.split(/[\\/]/u)
  let out = parts[parts.length - 1] ?? path
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    const next = `${parts[i]}/${out}`
    if (next.length > max) break
    out = next
  }
  return out.length > max ? `…${out.slice(-(max - 1))}` : out
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/u).filter(Boolean)
  return parts[parts.length - 1] || path
}

export function dirName(path: string): string {
  const normalized = path.replace(/\\/gu, '/')
  const idx = normalized.lastIndexOf('/')
  return idx > 0 ? path.slice(0, idx) : path
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export const PANE_COLORS: PaneColorLike[] = ['violet', 'pink', 'green', 'amber', 'cyan', 'rose', 'blue']

type PaneColorLike = 'violet' | 'pink' | 'green' | 'amber' | 'cyan' | 'rose' | 'blue'

export function nextPaneColor(count: number): PaneColorLike {
  return PANE_COLORS[count % PANE_COLORS.length]
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return ''
      const b = block as Record<string, unknown>
      if (b.type === 'text' && typeof b.text === 'string') return b.text
      return ''
    })
    .join('')
}

export function extractThinking(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return ''
      const b = block as Record<string, unknown>
      if (b.type === 'thinking' && typeof b.thinking === 'string') return b.thinking
      return ''
    })
    .join('\n\n')
}

export function extractToolCalls(content: unknown): { id: string; name: string; args: Record<string, unknown> }[] {
  if (!Array.isArray(content)) return []
  return content
    .filter((block): block is Record<string, unknown> => Boolean(block && typeof block === 'object'))
    .filter((block) => block.type === 'toolCall')
    .map((block) => ({
      id: String(block.id ?? ''),
      name: String(block.name ?? 'tool'),
      args: (block.arguments as Record<string, unknown>) ?? {}
    }))
}

export function toolSummary(name: string, args: Record<string, unknown>): string {
  const arg = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string) : '')
  switch (name) {
    case 'read':
      return arg('path') || '读取文件'
    case 'bash':
      return arg('command') || '运行命令'
    case 'edit':
      return arg('path') || '编辑文件'
    case 'write':
      return arg('path') || '写入文件'
    case 'grep':
      return [arg('pattern'), arg('path')].filter(Boolean).join(' · ') || '搜索内容'
    case 'find':
    case 'ls':
      return arg('path') || arg('pattern') || '浏览目录'
    case 'web_search':
      return arg('query') || '网络搜索'
    case 'fetch':
      return arg('url') || '抓取网页'
    default:
      return arg('path') || arg('command') || arg('query') || ''
  }
}

export function diffStats(diff: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1
    if (line.startsWith('-') && !line.startsWith('---')) removed += 1
  }
  return { added, removed }
}
