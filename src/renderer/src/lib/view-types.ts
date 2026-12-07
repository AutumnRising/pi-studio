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
  /** 生成中的 token 速率（tok/s）：decode=解码，prefill=预填充；空闲/未算出时为 0。
   *  解码速度的权威数据在 message_end 的 usage.output，所以生成中通常是 0，
   *  生成刚结束的那几秒才有值（与手机端同源）。 */
  speeds?: { decode: number; prefill: number }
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
