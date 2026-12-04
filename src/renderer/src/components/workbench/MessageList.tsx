import { useEffect, useMemo, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, History, Loader2, MessageSquareQuote } from 'lucide-react'
import type { ChatMessage, Pane } from '../../lib/view-types'
import { cn, formatClock, formatTokens, formatCost, timeAgo } from '../../lib/utils'
import { Markdown } from '../../lib/Markdown'
import { useApp } from '../../store/useApp'
import { openContextMenu } from '../../store/contextMenu'
import { ToolCard } from './ToolCard'
import { ImageGrid } from '../ImageGrid'
import { PiMark } from '../Logo'

function ThinkingBlock({ text, live }: { text: string; live?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(Boolean(live))
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? text : text.slice(0, 700)
  return (
    <div className="thinking-block">
      <button className="thinking-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        思考过程
        {live && <span className="pulse-dot" style={{ width: 5, height: 5 }} />}
        <span className="faint">{text.length > 700 && !expanded ? '（已截断）' : ''}</span>
      </button>
      {open && (
        <div className="thinking-text">
          {shown}
          {text.length > 700 && (
            <button className="thinking-toggle" style={{ marginLeft: 4 }} onClick={() => setExpanded((v) => !v)}>
              {expanded ? '收起' : '展开全部'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function MessageActions({ message, pane }: { message: ChatMessage; pane: Pane }): React.JSX.Element {
  const timeTravel = useApp((s) => s.timeTravel)
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'
  const copy = (): void => {
    void window.piStudio.clipboard.write(message.text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }
  return (
    <div className="msg-footer">
      {message.text.trim() && (
        <button className="msg-action" title="复制这条消息" onClick={copy}>
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? '已复制' : '复制'}
        </button>
      )}
      <button
        className="msg-action"
        title={isUser ? '回到这条提问之前：分叉出新会话，并把原问题填回输入框' : '从这条回复之后分叉出新会话，继续尝试其他方向'}
        onClick={() => void timeTravel(pane.id, message)}
      >
        <History size={11} />
        时间回溯
      </button>
    </div>
  )
}

function useElapsed(start: number, active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])
  return Math.max(0, Math.floor((now - start) / 1000))
}

function MessageRow({ message, pane }: { message: ChatMessage; pane: Pane }): React.JSX.Element {
  const isUser = message.role === 'user'
  const timeTravel = useApp((s) => s.timeTravel)
  const [showTools, setShowTools] = useState(true)
  const tools = (message.toolCalls ?? []).map((call) => pane.tools[call.id]).filter(Boolean)

  /** 选中文字时把「复制选中」放在第一项；Electron 默认没有原生右键菜单，不能直接放行 */
  const openMessageMenu = (event: ReactMouseEvent): void => {
    const selection = window.getSelection()?.toString().trim() ?? ''
    openContextMenu(
      event,
      [
        ...(selection
          ? [
              {
                key: 'copy-selection',
                label: `复制选中文字（${selection.length} 字）`,
                icon: <Copy size={13} />,
                onSelect: () => void window.piStudio.clipboard.write(selection)
              }
            ]
          : []),
        ...(message.text.trim()
          ? [
              {
                key: 'copy',
                label: selection ? '复制全文' : '复制',
                icon: <Copy size={13} />,
                onSelect: () => void window.piStudio.clipboard.write(message.text)
              }
            ]
          : []),
        {
          key: 'fork',
          label: '时间回溯',
          icon: <History size={13} />,
          hint: isUser ? '回到提问前' : '从此回复分叉',
          onSelect: () => void timeTravel(pane.id, message)
        }
      ],
      isUser ? '你的消息' : 'Pi 的回复'
    )
  }

  if (message.role === 'note') {
    if (message.noteKind === 'bash' && pane.tools[message.id]) {
      return (
        <div className="pane-note-wrap">
          <ToolCard tool={pane.tools[message.id]} />
        </div>
      )
    }
    return (
      <div className="pane-note">
        <MessageSquareQuote size={13} />
        {message.noteKind === 'compaction' ? '上下文已压缩' : message.noteKind === 'branch' ? '分支摘要' : '会话记录'}
        <span className="faint ellipsis" style={{ maxWidth: 420 }}>
          {message.text.slice(0, 160)}
        </span>
      </div>
    )
  }

  if (isUser) {
    return (
      <div className="msg user" onContextMenu={openMessageMenu}>
        <div className="msg-main">
          <div className="msg-head">
            <span className="who">你</span>
            <span>{formatClock(message.timestamp)}</span>
          </div>
          <div className="msg-body">{message.text}</div>
          {message.images?.length ? <ImageGrid images={message.images} /> : null}
          <MessageActions message={message} pane={pane} />
        </div>
        <div className="msg-avatar user">你</div>
      </div>
    )
  }

  return (
    <div className="msg" onContextMenu={openMessageMenu}>
      <div className="msg-avatar">
        <PiMark size={14} />
      </div>
      <div className="msg-main">
        <div className="msg-head">
          <span className="who">Pi</span>
          {message.model && <span className="mono" style={{ fontSize: 9.5 }}>{message.model}</span>}
          <span>{formatClock(message.timestamp)}</span>
        </div>
        {message.thinking && <ThinkingBlock text={message.thinking} />}
        {message.text && (
          <div className="msg-body">
            <Markdown text={message.text} basePath={pane.projectPath} />
          </div>
        )}
        {message.images?.length ? <ImageGrid images={message.images} /> : null}
        {message.error && <div className="msg-error">{message.error}</div>}
        {tools.length > 0 && (
          <div className="msg-tools">
            <button className="tool-group-toggle" onClick={() => setShowTools((v) => !v)}>
              {showTools ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              {tools.length} 个工具调用
            </button>
            {showTools && tools.map((tool) => <ToolCard key={tool.id} tool={tool} />)}
          </div>
        )}
        {message.usage && (
          <div className="msg-meta">
            <span title="输入 token：本轮提示词中未命中缓存的部分">↑ {formatTokens(message.usage.input)}</span>
            <span title="输出 token：思考 + 回答">↓ {formatTokens(message.usage.output)}</span>
            {(message.usage.reasoning > 0 || message.usage.output > 0) && (
              <span
                title={`本轮思考 ${formatTokens(message.usage.reasoning)} token · 回答 ${formatTokens(
                  Math.max(message.usage.output - message.usage.reasoning, 0)
                )} token`}
              >
                思考 {formatTokens(message.usage.reasoning)} · 回答{' '}
                {formatTokens(Math.max(message.usage.output - message.usage.reasoning, 0))}
              </span>
            )}
            {message.usage.cacheRead > 0 && <span title="命中提示词缓存的输入 token">缓存 {formatTokens(message.usage.cacheRead)}</span>}
            {message.usage.cost > 0 && <span>{formatCost(message.usage.cost)}</span>}
          </div>
        )}
        <MessageActions message={message} pane={pane} />
      </div>
    </div>
  )
}

export function MessageList({ pane, onStop }: { pane: Pane; onStop: () => void }): React.JSX.Element {
  const elapsed = useElapsed(pane.activityAt, pane.streaming || pane.status === 'thinking')
  const liveTools = useMemo(
    () => (pane.live?.toolCalls ?? []).map((call) => pane.tools[call.id]).filter(Boolean),
    [pane.live?.toolCalls, pane.tools]
  )
  const cancelQueueItem = useApp((s) => s.cancelQueueItem)
  // 两类队列合并展示，序号连续；kind/index 指回各自队列，用于撤回
  const queue: { text: string; kind: 'steering' | 'followUp'; index: number; no: number }[] = []
  pane.queue.steering.forEach((text, index) => {
    queue.push({ text, kind: 'steering', index, no: queue.length + 1 })
  })
  pane.queue.followUp.forEach((text, index) => {
    queue.push({ text, kind: 'followUp', index, no: queue.length + 1 })
  })

  return (
    <div className="thread">
      {pane.messages.map((message) => (
        <MessageRow key={message.id} message={message} pane={pane} />
      ))}

      {pane.live && (pane.live.text || pane.live.thinking || liveTools.length > 0) && (
        <div className="msg">
          <div className="msg-avatar">
            <PiMark size={14} />
          </div>
          <div className="msg-main">
            <div className="msg-head">
              <span className="who">Pi</span>
              {pane.model && <span className="mono" style={{ fontSize: 9.5 }}>{pane.model.name || pane.model.id}</span>}
              <span className="pane-live">
                <span className="pulse-dot" />
                生成中
              </span>
            </div>
            {pane.live.thinking && <ThinkingBlock text={pane.live.thinking} live />}
            {pane.live.text && (
              <div className="msg-body">
                <Markdown text={pane.live.text} basePath={pane.projectPath} />
                <span className="caret" />
              </div>
            )}
            {liveTools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} />
            ))}
          </div>
        </div>
      )}

      {(pane.streaming || pane.status === 'thinking') && (
        <div className="run-row">
          <span className="run-pill">
            <span className="spinner" />
            {pane.status === 'thinking' ? 'Pi 正在思考' : '正在运行'}
            <span className="faint">· {elapsed}s</span>
          </span>
          <button className="run-stop" onClick={onStop}>
            停止
          </button>
        </div>
      )}

      {queue.length > 0 && (
        <div className="queue-box">
          <div className="q-label">排队中的消息</div>
          {queue.map((item) => (
            <div key={`${item.kind}-${item.index}`} className="q-item">
              <span className="q-text">
                {item.no}. {item.text}
              </span>
              <button
                type="button"
                className="q-recall"
                title="撤回并放回输入框（可修改后重发）"
                onClick={() => void cancelQueueItem(pane.id, item.kind, item.index)}
              >
                撤回
              </button>
            </div>
          ))}
        </div>
      )}

      {pane.error && pane.status === 'error' && (
        <div className="pane-error">
          <strong>连接已中断</strong>
          <div style={{ marginTop: 4 }}>{pane.error}</div>
        </div>
      )}
    </div>
  )
}
