import { useMemo } from 'react'
import { Activity, Check, CircleSlash, Coins, Layers, Terminal, Timer, X } from 'lucide-react'
import type { Pane } from '../lib/view-types'
import { useApp } from '../store/useApp'
import { cn, formatCost, formatTokens, shortPath, timeAgo } from '../lib/utils'
import { Explorer } from './Explorer'

const TABS = [
  { key: 'context', label: '上下文' },
  { key: 'files', label: '文件' },
  { key: 'tools', label: '工具' }
] as const

function Meter({ percent }: { percent: number | null | undefined }): React.JSX.Element {
  const value = Math.max(0, Math.min(100, percent ?? 0))
  return (
    <div className="meter">
      <span style={{ width: `${value}%` }} className={cn(value > 85 && 'hot')} />
    </div>
  )
}

function CtxTab({ pane }: { pane: Pane }): React.JSX.Element {
  const compactPane = useApp((s) => s.compactPane)
  const stats = pane.stats
  const ctx = stats?.contextUsage
  // 上一条回答的平均速率（每条消息算一次，算出来后一直留到下一条）
  const speedParts: string[] = []
  if (pane.speeds && pane.speeds.decode > 0) speedParts.push(`解码 ${Math.round(pane.speeds.decode)} tok/s`)
  if (pane.speeds && pane.speeds.prefill > 0) speedParts.push(`预填充 ${Math.round(pane.speeds.prefill)} tok/s`)
  const speedText = speedParts.join(' · ')

  return (
    <>
      <div className="rp-card">
        <div className="rp-card-head">
          <Layers size={12} /> 会话
        </div>
        <div className="rp-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="kv">
            <span className="k">项目</span>
            <span className="v mono" title={pane.projectPath}>
              {shortPath(pane.projectPath, 30)}
            </span>
          </div>
          <div className="kv">
            <span className="k">会话</span>
            <span className="v mono" title={pane.sessionFile}>
              {pane.sessionId ? pane.sessionId.slice(0, 8) : '—'}
            </span>
          </div>
          <div className="kv">
            <span className="k">模型</span>
            <span className="v">{pane.model?.name || pane.model?.id || '未选择模型'}</span>
          </div>
          <div className="kv">
            <span className="k">思考等级</span>
            <span className="v">{pane.thinkingLevel || 'off'}</span>
          </div>
          <div className="kv">
            <span className="k">上下文</span>
            <span className="v">
              {ctx?.percent != null ? `${Math.round(ctx.percent)}%` : '—'}
              {ctx?.contextWindow ? <span style={{ color: 'var(--text-faint)' }}> / {formatTokens(ctx.contextWindow)}</span> : null}
            </span>
          </div>
          <Meter percent={ctx?.percent} />
          {/* 行一直在：这跟上面「上下文」一样是用量面板，没测到就显示 —。
              以前整行只在“有值的那 6 秒”里存在，用户从来碰不上（速度只可能出现在一条
              回答刚结束的瞬间），所以改成：不隐藏、值也不定时清。 */}
          <div className="kv">
            <span className="k">速率</span>
            <span
              className="v"
              title="上一条回答的速率：解码 = 输出 token ÷（首个字 → 本条结束）；预填充 = 输入 token ÷（请求 → 首个字）。生成中不会出现新值，因为 token 计数只在一条消息结束时才返回。"
            >
              {speedText || '—'}
            </span>
          </div>
          <button className="btn outline sm" style={{ width: '100%', justifyContent: 'center' }} onClick={() => void compactPane(pane.id)}>
            <Layers size={12} /> 压缩上下文
          </button>
        </div>
      </div>

      <div className="rp-card">
        <div className="rp-card-head">
          <Coins size={12} /> 用量统计
        </div>
        <div className="rp-card-body">
          <div className="stat-grid">
            <div className="stat">
              <div className="l">输入 Tokens</div>
              <div className="n">{formatTokens(stats?.tokens.input ?? 0)}</div>
            </div>
            <div className="stat">
              <div className="l">输出 Tokens</div>
              <div className="n">{formatTokens(stats?.tokens.output ?? 0)}</div>
            </div>
            <div className="stat">
              <div className="l">缓存读取</div>
              <div className="n">{formatTokens(stats?.tokens.cacheRead ?? 0)}</div>
            </div>
            <div className="stat">
              <div className="l">费用</div>
              <div className="n">{formatCost(stats?.cost ?? 0)}</div>
            </div>
          </div>
          <div className="kv" style={{ marginTop: 8 }}>
            <span className="k">消息 / 工具调用</span>
            <span className="v">
              {stats?.totalMessages ?? pane.messages.length} / {stats?.toolCalls ?? Object.keys(pane.tools).length}
            </span>
          </div>
        </div>
      </div>

      <div className="rp-card">
        <div className="rp-card-head">
          <Timer size={12} /> 待处理队列
        </div>
        <div
          className="rp-card-body"
          style={{
            padding: pane.queue.steering.length + pane.queue.followUp.length > 0 ? 9 : 4,
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          {pane.queue.steering.length + pane.queue.followUp.length === 0 && (
            <div className="rp-note">没有待处理任务</div>
          )}
          {pane.queue.steering.map((text, index) => (
            <div key={`s-${index}`} className="q-item">
              <span className="q-label">steer</span>
              {text}
            </div>
          ))}
          {pane.queue.followUp.map((text, index) => (
            <div key={`f-${index}`} className="q-item">
              <span className="q-label">follow-up</span>
              {text}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

function FilesTab({ pane }: { pane: Pane }): React.JSX.Element {
  return (
    <div className="rp-tree">
      <Explorer root={pane.projectPath} />
    </div>
  )
}

function ToolsTab({ pane }: { pane: Pane }): React.JSX.Element {
  const tools = useMemo(
    () => Object.values(pane.tools).sort((a, b) => b.startedAt - a.startedAt).slice(0, 40),
    [pane.tools]
  )
  const openFile = useApp((s) => s.openFile)

  if (tools.length === 0) {
    return <div className="rp-note">本次会话还没有工具调用。让 Pi 读文件或执行命令后，这里会出现调用记录。</div>
  }

  return (
    <div className="rp-card">
      <div className="rp-card-head">
        <Activity size={12} /> 调用记录 · {tools.length}
      </div>
      <div className="rp-card-body" style={{ padding: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {tools.map((tool) => {
          const filePath = typeof tool.args.path === 'string' ? tool.args.path : undefined
          return (
            <button
              key={tool.id}
              className="tool-row"
              title={filePath || tool.name}
              onClick={() => filePath && void openFile(filePath, pane.projectPath)}
            >
              <span className={cn('tool-ico', tool.status)}>
                {tool.status === 'running' ? (
                  <span className="spinner" />
                ) : tool.status === 'error' ? (
                  <CircleSlash size={11} />
                ) : tool.name === 'bash' ? (
                  <Terminal size={11} />
                ) : (
                  <Check size={11} />
                )}
              </span>
              <span className="name">{tool.name}</span>
              <span className="path">{typeof tool.args.command === 'string' ? tool.args.command : filePath || ''}</span>
              <span className="t">{timeAgo(tool.startedAt)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function RightPanel({ pane }: { pane?: Pane }): React.JSX.Element {
  const tab = useApp((s) => s.rightTab)
  const toggleRightPanel = useApp((s) => s.toggleRightPanel)

  return (
    <aside className="right-panel">
      <div className="rp-head">
        <div className="rp-tabs">
          {TABS.map((entry) => (
            <button
              key={entry.key}
              className={cn('rp-tab', tab === entry.key && 'active')}
              onClick={() => toggleRightPanel(true, entry.key)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <button className="icon-button tiny" title="收起右侧面板" onClick={() => toggleRightPanel(false)}>
          <X size={13} />
        </button>
      </div>
      <div className="rp-body">
        {tab === 'context' && (pane ? <CtxTab pane={pane} /> : <div className="rp-note">先创建或选择一个对话。</div>)}
        {tab === 'files' && (pane ? <FilesTab pane={pane} /> : <div className="rp-note">先创建或选择一个对话。</div>)}
        {tab === 'tools' && (pane ? <ToolsTab pane={pane} /> : <div className="rp-note">先创建或选择一个对话。</div>)}
      </div>
    </aside>
  )
}
