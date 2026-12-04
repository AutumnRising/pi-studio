import type { ModelInfo } from '@shared/types'

export type PaneColor = 'violet' | 'pink' | 'green' | 'amber' | 'cyan' | 'rose' | 'blue'

export interface ToolCallRef {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ToolState {
  id: string
  name: string
  args: Record<string, unknown>
  status: 'running' | 'done' | 'error'
  output: string
  details?: unknown
  isError: boolean
  durationMs?: number
  startedAt: number
  /** 工具结果里的图片（读图工具），data URI 或 pi-image:// 地址 */
  images?: string[]
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'note'
  text: string
  thinking?: string
  toolCalls?: ToolCallRef[]
  timestamp: number
  model?: string
  provider?: string
  /** 消息内容里的图片块，data URI 或 pi-image:// 地址 */
  images?: string[]
  usage?: {
    input: number
    output: number
    /** 输出 token 中属于思考（reasoning）的部分 */
    reasoning: number
    cacheRead: number
    cacheWrite: number
    totalTokens: number
    cost: number
  }
  error?: string
  noteKind?: 'compaction' | 'branch' | 'custom' | 'bash'
}

export interface SessionStats {
  tokens: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  cost: number
  contextUsage?: {
    tokens: number | null
    contextWindow: number
    percent: number | null
  }
  userMessages: number
  assistantMessages: number
  toolCalls: number
  totalMessages: number
}

export interface PendingUi {
  id: string
  method: string
  title?: string
  message?: string
  options?: string[]
  placeholder?: string
  prefill?: string
  notifyType?: string
}

export interface Pane {
  id: string
  projectId: string
  projectPath: string
  projectName: string
  sessionFile?: string
  sessionId?: string
  title: string
  color: PaneColor
  status: 'starting' | 'idle' | 'thinking' | 'streaming' | 'error'
  error?: string
  messages: ChatMessage[]
  tools: Record<string, ToolState>
  live: { text: string; thinking: string; toolCalls: ToolCallRef[] } | null
  streaming: boolean
  model?: ModelInfo
  models: ModelInfo[]
  thinkingLevel?: string
  thinkingLevels: string[]
  stats?: SessionStats
  draft: string
  queue: { steering: string[]; followUp: string[] }
  pendingUi?: PendingUi
  startedAt: number
  activityAt: number
  autoScroll: boolean
}

export type AppRoute = 'workbench' | 'home' | 'history' | 'models' | 'capabilities' | 'context' | 'settings'
export type PaneLayout = 'single' | 'columns' | 'rows' | 'grid'
