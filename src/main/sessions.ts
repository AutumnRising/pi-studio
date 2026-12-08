import { randomUUID } from 'node:crypto'
import { readdir, readFile, stat, access, writeFile, appendFile } from 'node:fs/promises'
import { join, basename, dirname } from 'node:path'
import type { SessionForkRequest, SessionForkResult, SessionSummary, UsagePoint, UsageReport } from '@shared/types'
import { piSessionsDir, isPathInside, pathKey } from './paths'

interface DayUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  tokens: number
  cost: number
}

interface ParsedSession {
  summary: SessionSummary
  days: Map<string, DayUsage>
  /** 来自 header.parentSession：时间回溯产生的新文件会记录来源 */
  parent?: string
  /** 会话文件里是否写过 session_info（用户命名或回溯时自动命名） */
  named: boolean
  /** 解析出的原始标题，回溯分支每轮据此重新编号，避免缓存里留下过期序号 */
  baseTitle: string
}

interface CacheEntry extends ParsedSession {
  mtimeMs: number
  size: number
}

const cache = new Map<string, CacheEntry>()
const MAX_PARSE_BYTES = 14 * 1024 * 1024
const MAX_SESSIONS = 400

function textOf(content: unknown): string {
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

function cleanTitle(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/[#>*_`]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 72)
}

function localDate(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${y}-${m}-${day}`
}

function parseLines(lines: string[], fallbackMtime: number): ParsedSession {
  let sessionId = ''
  let cwd = ''
  let createdAt = fallbackMtime
  let updatedAt = fallbackMtime
  let title = ''
  let named = false
  let parent: string | undefined
  let preview = ''
  let messageCount = 0
  let tokens = 0
  let cost = 0
  let model: string | undefined
  let provider: string | undefined
  let firstUserSeen = false
  const days = new Map<string, DayUsage>()

  const addUsage = (usage: any, ts: number) => {
    if (!usage || typeof usage !== 'object') return
    const input = Number(usage.input) || 0
    const output = Number(usage.output) || 0
    const cacheRead = Number(usage.cacheRead) || 0
    const cacheWrite = Number(usage.cacheWrite) || 0
    const total = Number(usage.totalTokens) || input + output + cacheRead + cacheWrite
    const c = Number(usage.cost?.total) || 0
    if (total <= 0 && c <= 0) return
    tokens += total
    cost += c
    const key = localDate(ts)
    const day = days.get(key) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0 }
    day.input += input
    day.output += output
    day.cacheRead += cacheRead
    day.cacheWrite += cacheWrite
    day.tokens += total
    day.cost += c
    days.set(key, day)
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    let entry: any
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const ts = entry.timestamp ? Date.parse(entry.timestamp) : NaN
    if (Number.isFinite(ts)) updatedAt = Math.max(updatedAt, ts)

    if (entry.type === 'session') {
      sessionId = String(entry.id ?? '')
      cwd = String(entry.cwd ?? '')
      if (typeof entry.parentSession === 'string' && entry.parentSession.trim()) parent = entry.parentSession.trim()
      if (Number.isFinite(ts)) createdAt = ts
      continue
    }
    if (entry.type === 'session_info') {
      if (typeof entry.name === 'string' && entry.name.trim()) {
        title = entry.name.trim()
        /*
         * 只有「本文件自己起的名」才算用户命名。
         * 2026-12-08 实测：所有回溯分支都没编号，根因是回溯沿 parentId 复制链路时把源会话的
         * 命名条目一起带进了新文件（那个文件 12-08 创建，名字却写着 12-07、还在文件中间），
         * 于是每个分支都被当成「用户手动命名过」而跳过编号。名字的时间早于本会话创建时间
         * 的就是继承来的，不算重命名；用户真的改名是事后追加，时间一定不早于创建。
         */
        named = !(Number.isFinite(ts) && ts < createdAt)
      }
      continue
    }
    if (entry.type === 'model_change') {
      if (entry.modelId) model = String(entry.modelId)
      if (entry.provider) provider = String(entry.provider)
      continue
    }
    if (entry.type === 'message' && entry.message) {
      const msg = entry.message
      if (msg.role === 'user') {
        messageCount += 1
        const text = textOf(msg.content)
        if (!firstUserSeen && text.trim()) {
          firstUserSeen = true
          preview = cleanTitle(text).slice(0, 120)
        }
      } else if (msg.role === 'assistant') {
        messageCount += 1
        if (msg.model) model = String(msg.model)
        if (msg.provider) provider = String(msg.provider)
        const msgTs = Number(msg.timestamp) || (Number.isFinite(ts) ? ts : updatedAt)
        addUsage(msg.usage, msgTs)
      } else if (msg.role === 'toolResult') {
        const msgTs = Number(msg.timestamp) || (Number.isFinite(ts) ? ts : updatedAt)
        addUsage(msg.usage, msgTs)
      }
    }
  }

  const fallbackTitle = preview || (title ? title : '新对话')
  const baseTitle = title || fallbackTitle
  return {
    summary: {
      id: sessionId || basename(''),
      file: '',
      cwd,
      title: baseTitle,
      createdAt,
      updatedAt,
      messageCount,
      tokens,
      cost,
      model,
      provider,
      preview,
      parentSession: parent
    },
    days,
    parent,
    named,
    baseTitle
  }
}

/**
 * 超过解析上限的会话：上限之外的行不再逐行 JSON.parse（一条工具输出就几百 KB），
 * 但**必须继续放行 `session_info`**——改名是往文件末尾追加的。
 * 2026-12-08 实测：一条 37 MB 的会话被截到 14 MB 之后，用户追加的改名一条都读不到，
 * 侧栏和手机上一直显示「原名 · 回溯 1」，改几次都没反应；同项目里普通大小的会话改名正常。
 * 截断是为了省解析开销，**不该顺手把改名截掉**。筛行只花一次字符串包含，相对整份读取可忽略。
 */
function limitParseLines(lines: string[], size: number): string[] {
  if (size <= MAX_PARSE_BYTES) return lines
  let budget = MAX_PARSE_BYTES
  return lines.filter((line) => {
    if (line.length <= budget) {
      budget -= line.length
      return true
    }
    return line.includes('"session_info"')
  })
}

async function parseSessionFile(file: string, size: number, mtimeMs: number): Promise<ParsedSession> {
  // 整份读进来（原来的「只读前 14 MB」其实也是整份读完再切），截断交给 limitParseLines 按行做
  const raw = await readFile(file, 'utf8')
  const lines = raw.split('\n')
  // 超限文件被切掉的半行 JSON 解析不了，会被自然跳过（这里不额外处理）
  const parsed = parseLines(limitParseLines(lines, size), mtimeMs)
  parsed.summary.file = file
  if (!parsed.summary.id) parsed.summary.id = basename(file, '.jsonl').split('_').pop() || basename(file)
  return parsed
}

const FORK_SUFFIX = / · 回溯 (\d+)$/u

/** 把「原标题 · 回溯 N」还原成原标题，回溯出来的分支继续沿用同一族编号 */
function forkBase(title: string): string {
  return title.replace(FORK_SUFFIX, '').trim() || title
}

/** 从标题里读分支序号，没有则返回 0 */
function forkNumber(title: string): number {
  const matched = FORK_SUFFIX.exec(title)
  return matched ? Number(matched[1]) || 0 : 0
}

/**
 * 给没有显式命名的回溯分支补上可区分的标题。
 * 同一来源会话（沿 parentSession 追到根）的分支按创建时间编号，
 * 因此侧栏里多次回溯会显示成「原标题 · 回溯 1 / 2 / 3」。
 */
function nameForkBranches(entries: ParsedSession[]): void {
  if (entries.length === 0) return
  const byFile = new Map(entries.map((entry) => [pathKey(entry.summary.file), entry]))
  /**
   * 溯源到同族的键：能一路找到根就用根文件路径；来源文件已被删除/目录被移动时，
   * 退回用缺失的父路径做键，这样同一来源的分支仍然能凑到一组连续编号。
   */
  const familyKeyOf = (entry: ParsedSession): string => {
    let cursor = entry
    const seen = new Set<string>([pathKey(entry.summary.file)])
    for (;;) {
      const parentKey = cursor.parent ? pathKey(cursor.parent) : ''
      if (!parentKey) return pathKey(cursor.summary.file)
      const parent = byFile.get(parentKey)
      if (!parent) return parentKey
      if (seen.has(parentKey)) return pathKey(cursor.summary.file)
      seen.add(parentKey)
      cursor = parent
    }
  }
  const families = new Map<string, ParsedSession[]>()
  for (const entry of entries) {
    const key = familyKeyOf(entry)
    const list = families.get(key) ?? []
    list.push(entry)
    families.set(key, list)
  }
  for (const [key, list] of families) {
    const forks = list.filter((entry) => entry.parent).sort((a, b) => a.summary.createdAt - b.summary.createdAt)
    if (forks.length === 0) continue
    const root = list.find((entry) => !entry.parent) ?? byFile.get(key) ?? forks[0]
    const base = forkBase(root.baseTitle)
    forks.forEach((fork, index) => {
      // 用户手动命名过的分支保留自己的名字，只给其余分支补序号
      if (!fork.named) fork.summary.title = `${base} · 回溯 ${index + 1}`
    })
  }
}

async function collectFiles(): Promise<{ file: string; size: number; mtimeMs: number }[]> {
  const root = piSessionsDir()
  let dirs: string[] = []
  try {
    dirs = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(root, d.name))
  } catch {
    return []
  }
  const files: { file: string; size: number; mtimeMs: number }[] = []
  for (const dir of dirs) {
    let names: string[] = []
    try {
      names = (await readdir(dir)).filter((name) => name.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const name of names) {
      const file = join(dir, name)
      try {
        const s = await stat(file)
        files.push({ file, size: s.size, mtimeMs: s.mtimeMs })
      } catch {
        // session vanished while scanning
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return files.slice(0, MAX_SESSIONS)
}

export async function listSessions(projectPath?: string): Promise<SessionSummary[]> {
  const files = await collectFiles()
  const out: SessionSummary[] = []
  const parsedList: ParsedSession[] = []
  const seen = new Set<string>()
  for (const info of files) {
    seen.add(info.file)
    const cached = cache.get(info.file)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      out.push(cached.summary)
      parsedList.push(cached)
      continue
    }
    try {
      const parsed = await parseSessionFile(info.file, info.size, info.mtimeMs)
      cache.set(info.file, { ...parsed, mtimeMs: info.mtimeMs, size: info.size })
      out.push(parsed.summary)
      parsedList.push(parsed)
    } catch {
      // ignore unreadable session
    }
  }
  for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key)
  // 标题依赖同族的其他会话，必须在全量列表上计算
  nameForkBranches(parsedList)
  const filtered = projectPath
    ? out.filter((s) => pathKey(s.cwd) === pathKey(projectPath))
    : out
  return filtered.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function usageReport(days = 120): Promise<UsageReport> {
  await listSessions()
  const merged = new Map<string, DayUsage>()
  for (const entry of cache.values()) {
    for (const [date, usage] of entry.days) {
      const current = merged.get(date) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0 }
      current.input += usage.input
      current.output += usage.output
      current.cacheRead += usage.cacheRead
      current.cacheWrite += usage.cacheWrite
      current.tokens += usage.tokens
      current.cost += usage.cost
      merged.set(date, current)
    }
  }
  const points: UsagePoint[] = []
  const today = new Date()
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    const key = localDate(d.getTime())
    const usage = merged.get(key) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0 }
    points.push({ date: key, ...usage })
  }
  const totalTokens = points.reduce((sum, p) => sum + p.tokens, 0)
  const totalCost = points.reduce((sum, p) => sum + p.cost, 0)
  const last7 = points.slice(-7).reduce((sum, p) => sum + p.tokens, 0)
  const peak = points.reduce((max, p) => Math.max(max, p.tokens), 0)
  return { points, totalTokens, totalCost, last7Days: last7, peak }
}

export async function discoverRecentProjects(limit = 6): Promise<{ path: string; lastUsed: number }[]> {
  const sessions = await listSessions()
  // 同一目录可能因分隔符/大小写不同被写成多种形式，按归一化键合并
  const byCwd = new Map<string, { path: string; lastUsed: number }>()
  for (const s of sessions) {
    if (!s.cwd) continue
    const key = pathKey(s.cwd)
    const prev = byCwd.get(key)
    byCwd.set(key, {
      path: prev?.path ?? s.cwd,
      lastUsed: Math.max(prev?.lastUsed ?? 0, s.updatedAt)
    })
  }
  const sorted = [...byCwd.values()].sort((a, b) => b.lastUsed - a.lastUsed)
  const out: { path: string; lastUsed: number }[] = []
  for (const { path, lastUsed } of sorted) {
    try {
      await access(path)
      out.push({ path, lastUsed })
    } catch {
      // project was moved or deleted
    }
    if (out.length >= limit) break
  }
  return out
}

interface SessionFileEntry {
  type: string
  id: string
  parentId?: string | null
  name?: string
  message?: { role?: string; timestamp?: number; content?: unknown }
}

/**
 * 时间回溯：把会话在指定消息处分叉成新的 JSONL 文件。
 * - 用户消息：分支到它之前，并返回原文本用于回填输入框（等同于「回到这里重新提问」）；
 * - 助手消息：分支到它之后，连同紧随其后的工具结果一起保留，避免留下悬空的 tool call。
 * 新文件与源文件同目录，header 记录 parentSession，便于追溯来源；源文件不做任何改动。
 */
export async function forkSession(request: SessionForkRequest): Promise<SessionForkResult> {
  const source = request.sessionFile
  if (!isPathInside(source, piSessionsDir()) || !source.toLowerCase().endsWith('.jsonl')) {
    throw new Error('只能回溯 pi 会话目录内的 .jsonl 记录')
  }
  const raw = await readFile(source, 'utf8')
  let header: { version?: number; cwd?: string } | undefined
  const entries: SessionFileEntry[] = []
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim()) continue
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    if (parsed.type === 'session') {
      header = parsed as { version?: number; cwd?: string }
      continue
    }
    if (typeof parsed.id === 'string') entries.push(parsed as unknown as SessionFileEntry)
  }
  if (!header) throw new Error('无法解析会话文件')

  const isRole = (entry: SessionFileEntry, role: string): boolean =>
    entry.type === 'message' && entry.message?.role === role
  let targetIndex = entries.findIndex(
    (entry) => isRole(entry, request.role) && Number(entry.message?.timestamp) === request.timestamp
  )
  // 刚发出的用户消息在界面上还是本地乐观记录，时间戳可能比落盘值早几毫秒，退回按文本匹配
  if (targetIndex < 0 && request.role === 'user' && request.text?.trim()) {
    const wanted = request.text.trim()
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]
      if (isRole(entry, 'user') && textOf(entry.message?.content).trim() === wanted) {
        targetIndex = i
        break
      }
    }
  }
  if (targetIndex < 0) throw new Error('没有找到这条消息的记录，可能尚未写入或已被压缩')
  const target = entries[targetIndex]

  let leaf: SessionFileEntry | undefined
  if (request.role === 'user') {
    leaf = target.parentId ? entries.find((entry) => entry.id === target.parentId) : undefined
  } else {
    leaf = target
    let cursor = targetIndex
    // 助手消息后紧跟的工具结果属于同一条回复，一并保留；遇到下一条消息/用户输入即停止
    while (cursor + 1 < entries.length) {
      const next = entries[cursor + 1]
      const keep = (next.type === 'message' && next.message?.role === 'toolResult') || next.type === 'context_edit'
      if (!keep) break
      leaf = next
      cursor += 1
    }
  }

  // 从叶子沿 parentId 回溯路径，不把同一文件里可能存在的其他分支带进来
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const chain: SessionFileEntry[] = []
  const seen = new Set<string>()
  let cursor = leaf
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    chain.push(cursor)
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined
  }
  chain.reverse()

  // 分支标题：沿 parentSession 找到同一来源的会话族，按已有分支数续号
  const sessions = await listSessions()
  const byFile = new Map(sessions.map((session) => [pathKey(session.file), session]))
  const rootKeyOf = (file: string): string => {
    let key = pathKey(file)
    const walked = new Set<string>()
    for (;;) {
      const entry = byFile.get(key)
      const parentKey = entry?.parentSession ? pathKey(entry.parentSession) : ''
      if (!parentKey) return key
      if (walked.has(parentKey)) return key
      // 来源文件已被删除时仍用它的路径做族键，保证同一来源的分支一起编号
      if (!byFile.has(parentKey)) return parentKey
      walked.add(parentKey)
      key = parentKey
    }
  }
  let sourceTitle = ''
  for (const entry of entries) {
    if (entry.type === 'session_info' && typeof entry.name === 'string' && entry.name.trim()) {
      sourceTitle = entry.name.trim()
    }
  }
  if (!sourceTitle) {
    const firstUser = entries.find((entry) => isRole(entry, 'user'))
    sourceTitle = cleanTitle(textOf(firstUser?.message?.content))
  }
  const sourceKey = pathKey(source)
  const rootKey = rootKeyOf(sourceKey)
  const family = sessions.filter((session) => rootKeyOf(session.file) === rootKey)
  const base = forkBase(byFile.get(rootKey)?.title || byFile.get(sourceKey)?.title || sourceTitle || '会话')
  const forkCount = family.filter((session) => session.parentSession).length
  const usedNumbers = family.map((session) => forkNumber(session.title)).filter((n) => n > 0)
  const nextNumber = Math.max(forkCount, ...usedNumbers, 0) + 1
  const title = `${base} · 回溯 ${nextNumber}`

  const id = randomUUID()
  const now = new Date()
  const newFile = join(dirname(source), `${now.toISOString().replace(/[:.]/gu, '-')}_${id}.jsonl`)
  const nextHeader = {
    type: 'session',
    version: header.version ?? 3,
    id,
    timestamp: now.toISOString(),
    cwd: header.cwd ?? '',
    parentSession: source
  }
  // 不写 session_info：标题由 listSessions 按族动态编号，源会话改名或删除其他分支后能跟着变。
  // 链路里的命名条目也要剔掉：它是源会话的名字，带进新文件会让这个分支看起来「被手动命名过」，
  // 从此永远不参与自动编号（就是上面那个 bug 的另一半）。
  const body = chain.filter((entry) => entry.type !== 'session_info')
  const lines = [JSON.stringify(nextHeader), ...body.map((entry) => JSON.stringify(entry))]
  await writeFile(newFile, `${lines.join('\n')}\n`, 'utf8')

  const prompt = request.role === 'user' ? textOf(target.message?.content).trim() : ''
  return {
    file: newFile,
    id,
    cwd: nextHeader.cwd,
    title,
    prompt: prompt || undefined,
    entries: chain.length
  }
}

function normalizeSessionName(rawName: string): string {
  const name = String(rawName ?? '')
    .replace(/[\r\n]+/gu, ' ')
    .trim()
  if (!name) throw new Error('会话名称不能为空')
  return name.slice(0, 120)
}

/**
 * 直接往会话文件追加一条 session_info（会话没有打开时的重命名路径）。
 * pi 自己重命名也会写同样的条目，因此两边格式一致。
 */
export async function appendSessionName(sessionFile: string, rawName: string): Promise<void> {
  if (!isPathInside(sessionFile, piSessionsDir()) || !sessionFile.toLowerCase().endsWith('.jsonl')) {
    throw new Error('只能重命名 pi 会话目录内的 .jsonl 记录')
  }
  const name = normalizeSessionName(rawName)
  const raw = await readFile(sessionFile, 'utf8')
  let parentId: string | null = null
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as { id?: unknown }
      if (typeof entry.id === 'string') parentId = entry.id
    } catch {
      // 截断的尾行忽略
    }
  }
  const next = {
    type: 'session_info',
    id: randomUUID().slice(0, 8),
    parentId,
    timestamp: new Date().toISOString(),
    name
  }
  await appendFile(sessionFile, `${raw.length > 0 && !raw.endsWith('\n') ? '\n' : ''}${JSON.stringify(next)}\n`, 'utf8')
  cache.delete(sessionFile)
}
