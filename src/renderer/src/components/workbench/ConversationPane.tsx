import { useEffect, useRef } from 'react'
import {
  ChevronDown,
  Columns2,
  Grid2X2,
  LayoutPanelLeft,
  Maximize2,
  MoreHorizontal,
  PanelRight,
  Rows2,
  X
} from 'lucide-react'
import type { Pane, PaneLayout } from '../../lib/view-types'
import { useApp } from '../../store/useApp'
import { cn, shortPath } from '../../lib/utils'
import { MessageList } from './MessageList'
import { Composer } from './Composer'
import { PiMark } from '../Logo'
import { ExtensionDialog } from './ExtensionDialog'

const SUGGESTIONS = ['阅读并总结这个项目', '修复失败的测试', '解释当前目录的代码', '生成一份提交信息']

const NEXT_LAYOUT: Record<PaneLayout, PaneLayout> = {
  single: 'columns',
  columns: 'rows',
  rows: 'grid',
  grid: 'single'
}

const LAYOUT_LABEL: Record<PaneLayout, string> = {
  single: '单栏',
  columns: '左右分栏',
  rows: '上下分屏',
  grid: '四宫格'
}

function LayoutIcon({ layout }: { layout: PaneLayout }): React.JSX.Element {
  if (layout === 'columns') return <Columns2 size={13} />
  if (layout === 'rows') return <Rows2 size={13} />
  if (layout === 'grid') return <Grid2X2 size={13} />
  return <LayoutPanelLeft size={13} />
}

export function ConversationPane({ pane, active }: { pane: Pane; active: boolean }): React.JSX.Element {
  const bodyRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const closePane = useApp((s) => s.closePane)
  const setActivePane = useApp((s) => s.setActivePane)
  const setDraft = useApp((s) => s.setDraft)
  const stopPane = useApp((s) => s.stopPane)
  const layout = useApp((s) => s.layout)
  const setLayout = useApp((s) => s.setLayout)
  const toggleRight = useApp((s) => s.toggleRightPanel)

  useEffect(() => {
    const el = bodyRef.current
    if (!el || !stick.current) return
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight
    })
  }, [pane.messages.length, pane.live?.text, pane.live?.thinking, pane.tools, pane.streaming, pane.status])

  useEffect(() => {
    if (!active) return
    stick.current = true
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [active, pane.id])

  const onScroll = (): void => {
    const el = bodyRef.current
    if (!el) return
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
  }

  const empty = pane.messages.length === 0 && !pane.live

  return (
    <section
      className={cn('pane', `color-${pane.color}`, active && 'active')}
      onMouseDown={() => setActivePane(pane.id)}
    >
      <div className="pane-head" onDoubleClick={() => setLayout('single')}>
        <span className="pane-head-dot" />
        <div className="pane-breadcrumb">
          <span className="crumb-project">{shortPath(pane.projectPath, 26)}</span>
          <span style={{ color: 'var(--text-faint)' }}>/</span>
          <span className="crumb-title">{pane.title}</span>
        </div>
        {pane.streaming && (
          <span className="pane-live">
            <span className="pulse-dot" />
            运行中
          </span>
        )}
        {pane.sessionId && (
          <span className="pane-pill mono" title={pane.sessionFile || pane.sessionId}>
            {pane.sessionId.slice(0, 8)}
          </span>
        )}
        <div className="pane-head-actions">
          <button
            className="icon-button tiny"
            title={`切换布局（当前：${LAYOUT_LABEL[layout]}）`}
            onClick={() => setLayout(NEXT_LAYOUT[layout])}
          >
            <LayoutIcon layout={layout} />
          </button>
          <button className="icon-button tiny" title="右侧面板" onClick={() => toggleRight()}>
            <PanelRight size={13} />
          </button>
          <button className="icon-button tiny" title="最大化" onClick={() => setLayout('single')}>
            <Maximize2 size={12} />
          </button>
          <button className="icon-button tiny" title="关闭对话" onClick={() => void closePane(pane.id)}>
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="pane-body" ref={bodyRef} onScroll={onScroll}>
        {empty ? (
          <div className="pane-empty">
            <div className="pane-empty-logo">
              <PiMark size={24} />
            </div>
            <h2>{pane.status === 'starting' ? '正在启动 Pi…' : '开始一个新的对话'}</h2>
            <p>
              {pane.status === 'starting'
                ? '正在以 RPC 模式连接 pi 运行时，会话将继承你的模型、技能与项目配置。'
                : 'Pi 可以直接阅读代码、运行命令、修改文件。描述目标，它会自己选择工具。'}
            </p>
            {pane.status === 'starting' ? (
              <div className="run-pill" style={{ marginTop: 10 }}>
                <span className="spinner" />
                连接中
              </div>
            ) : (
              <div className="pane-suggestions">
                {SUGGESTIONS.map((text) => (
                  <button key={text} className="suggestion" onClick={() => setDraft(pane.id, text)}>
                    {text}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="pane-inner">
            <MessageList pane={pane} onStop={() => void stopPane(pane.id)} />
          </div>
        )}
      </div>

      <Composer pane={pane} />
      {pane.pendingUi && <ExtensionDialog pane={pane} />}
    </section>
  )
}
