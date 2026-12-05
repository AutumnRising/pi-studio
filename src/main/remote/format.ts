import type { RemoteMessage } from '@shared/types'

type Block = Record<string, unknown>

/** 把 base64 图片交给主进程落盘，返回可用作 `<img src>` 的站内路径 */
export type ImageSink = (data: string, mimeType: string) => Promise<string | undefined>

function blocks(content: unknown): Block[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (!Array.isArray(content)) return []
  return content.filter((block): block is Block => Boolean(block && typeof block === 'object'))
}

function textOf(content: unknown): string {
  return blocks(content)
    .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('')
}

function thinkingOf(content: unknown): string {
  return blocks(content)
    .map((block) => (block.type === 'thinking' && typeof block.thinking === 'string' ? block.thinking : ''))
    .join('\n\n')
}

function toolCallsOf(content: unknown): { id: string; name: string }[] {
  return blocks(content)
    .filter((block) => block.type === 'toolCall')
    .map((block) => ({ id: String(block.id ?? ''), name: String(block.name ?? 'tool') }))
}

async function imagesOf(content: unknown, sink?: ImageSink): Promise<string[]> {
  if (!sink) return []
  const urls: string[] = []
  for (const block of blocks(content)) {
    if (block.type !== 'image' || typeof block.data !== 'string') continue
    const name = await sink(block.data, String(block.mimeType ?? ''))
    if (name) urls.push(`/api/image/${name}`)
  }
  return urls
}

/**
 * 把 pi 的原始消息压成手机端够用的结构。
 * 手机不做流式拼接，只渲染主进程给的完整列表，避免两端状态不一致。
 * 图片块会被转存成 `/api/image/...` 引用，消息体始终很小。
 */
export async function normalizeRemoteMessages(raw: unknown[], sink?: ImageSink): Promise<RemoteMessage[]> {
  const messages: RemoteMessage[] = []
  const status = new Map<string, 'running' | 'done' | 'error'>()

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const msg = item as Record<string, any>
    const role = msg.role

    if (role === 'user') {
      const text = textOf(msg.content)
      const images = await imagesOf(msg.content, sink)
      if (!text.trim() && images.length === 0) continue
      messages.push({
        id: `u-${messages.length}`,
        role: 'user',
        text,
        images: images.length ? images : undefined,
        timestamp: Number(msg.timestamp) || Date.now()
      })
      continue
    }

    if (role === 'assistant') {
      const text = textOf(msg.content)
      const thinking = thinkingOf(msg.content)
      const calls = toolCallsOf(msg.content)
      // 少数 provider 会把模型生成的图直接塞回 assistant 内容块
      const images = await imagesOf(msg.content, sink)
      if (!text.trim() && !thinking.trim() && calls.length === 0 && images.length === 0) continue
      for (const call of calls) if (call.id && !status.has(call.id)) status.set(call.id, 'done')
      const usage = msg.usage
      messages.push({
        id: `a-${messages.length}`,
        role: 'assistant',
        text,
        thinking: thinking || undefined,
        images: images.length ? images : undefined,
        tools: calls.length
          ? calls.map((call) => ({ id: call.id, name: call.name, status: status.get(call.id) ?? 'done' }))
          : undefined,
        timestamp: Number(msg.timestamp) || Date.now(),
        usage: usage
          ? {
              input: Number(usage.input ?? 0),
              output: Number(usage.output ?? 0),
              cost: Number(usage.cost?.total ?? 0)
            }
          : undefined
      })
      continue
    }

    if (role === 'toolResult') {
      const id = String(msg.toolCallId ?? '')
      if (id) status.set(id, msg.isError ? 'error' : 'done')
      // 回填到对应助手消息的工具状态，手机端只显示成功/失败颜色
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const target = messages[i]
        const call = target.tools?.find((entry) => entry.id === id)
        if (call) {
          call.status = msg.isError ? 'error' : 'done'
          break
        }
      }
      // 读图类工具会把图片放在工具结果里，单独作为一条图片消息展示
      const images = await imagesOf(msg.content, sink)
      if (images.length) {
        messages.push({
          id: `n-${messages.length}`,
          role: 'note',
          text: '',
          images,
          timestamp: Number(msg.timestamp) || Date.now(),
          noteKind: 'image'
        })
      }
      continue
    }

    if (role === 'bashExecution') {
      const output = typeof msg.output === 'string' ? msg.output : ''
      if (!output.trim()) continue
      messages.push({
        id: `n-${messages.length}`,
        role: 'note',
        text: output,
        timestamp: Number(msg.timestamp) || Date.now(),
        noteKind: 'bash'
      })
    }
  }

  return messages
}
