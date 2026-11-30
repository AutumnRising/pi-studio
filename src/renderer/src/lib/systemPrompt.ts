import type { SystemPromptSection, SystemPromptSnapshot, SystemToolPrompt } from '@shared/types'

const SECTION_LABELS: Record<string, string> = {
  preamble: '基础人设',
  tools: '工具清单',
  rules: '行为规则',
  docs: 'pi 文档指引',
  addendum: '追加系统提示词',
  project_context: '项目上下文（AGENTS.md）',
  skills: '技能索引',
  cwd: '工作目录'
}

const SECTION_ORDER = ['preamble', 'tools', 'rules', 'docs', 'addendum', 'project_context', 'skills', 'cwd']

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return ''
      const item = block as Record<string, unknown>
      return item.type === 'text' && typeof item.text === 'string' ? item.text : ''
    })
    .join('')
}

function normalizeTools(list: unknown): SystemToolPrompt[] {
  if (!Array.isArray(list)) return []
  const out: SystemToolPrompt[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const tool = entry as Record<string, unknown>
    if (typeof tool.name !== 'string' || !tool.name) continue
    out.push({
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters: tool.parameters
    })
  }
  return out
}

/**
 * pi 把系统提示词分段持久化在 system 消息里：首条给出完整 sections 与 toolsAdded，
 * 后续消息按名字 patch（null 删除）并增删工具。这里按同样规则回放出当前状态。
 */
export function buildSystemPromptSnapshot(raw: unknown[], sessionFile?: string): SystemPromptSnapshot {
  const sections = new Map<string, string>()
  const tools = new Map<string, SystemToolPrompt>()
  for (const message of raw) {
    if (!message || typeof message !== 'object') continue
    const msg = message as Record<string, any>
    if (msg.role !== 'system') continue
    const patch = msg.sections
    if (patch && typeof patch === 'object') {
      for (const [name, value] of Object.entries(patch)) {
        if (value === null) sections.delete(name)
        else if (typeof value === 'string') sections.set(name, value)
      }
    } else {
      const text = contentText(msg.content)
      if (text.trim()) sections.set('preamble', text)
    }
    for (const tool of normalizeTools(msg.toolsAdded)) tools.set(tool.name, tool)
    for (const tool of normalizeTools(msg.toolsRemoved)) tools.delete(tool.name)
  }

  const ordered: SystemPromptSection[] = []
  const names = [...sections.keys()].sort((a, b) => {
    const ai = SECTION_ORDER.indexOf(a)
    const bi = SECTION_ORDER.indexOf(b)
    if (ai === -1 && bi === -1) return a.localeCompare(b)
    if (ai === -1) return 1
    if (bi === -1) return -1
    return ai - bi
  })
  for (const name of names) {
    const content = sections.get(name) ?? ''
    ordered.push({ name, label: SECTION_LABELS[name] ?? name, content })
  }

  return {
    sections: ordered,
    tools: [...tools.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sessionFile,
    capturedAt: Date.now()
  }
}

/** 从当前 pane 拉取消息并回放系统提示词；没有打开对话时返回 null */
export async function captureSystemPrompt(paneId: string, sessionFile?: string): Promise<SystemPromptSnapshot | null> {
  const response = (await window.piStudio.pi.command(paneId, { type: 'get_messages' }, 20_000)) as {
    success?: boolean
    error?: string
    data?: { messages?: unknown[] }
  }
  if (response.success === false) throw new Error(response.error || '读取会话消息失败')
  const messages = response.data?.messages ?? []
  const snapshot = buildSystemPromptSnapshot(messages, sessionFile)
  if (snapshot.sections.length === 0 && snapshot.tools.length === 0) return null
  return snapshot
}
