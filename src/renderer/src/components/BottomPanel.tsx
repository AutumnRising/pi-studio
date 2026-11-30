import { useEffect, useRef, useState } from 'react'
import { ChevronUp, Plus, Terminal as TerminalIcon, Trash2, X } from 'lucide-react'
import type { Pane } from '../lib/view-types'
import { useApp } from '../store/useApp'
import { cn, shortPath } from '../lib/utils'

interface TermTab {
  id: string
  cwd: string
  title: string
}

/** 底部面板：终端 + 会话输出。终端是行式交互（cmd.exe / $SHELL -l），并非完整 TTY 仿真。 */
export function BottomPanel({ pane }: { pane?: Pane }): React.JSX.Element {
  const open = useApp((s) => s.bottomOpen)
  const tab = useApp((s) => s.bottomTab)
  const setTab = useApp((s) => s.setBottomTab)
  const toggleBottom = useApp((s) => s.toggleBottomPanel)
  const [tabs, setTabs] = useState<TermTab[]>([])
  const [activeId, setActiveId] = useState<string | undefined>(undefined)
  const [buffers, setBuffers] = useState<Record<string, string>>({})
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const inputRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const cwd = pane?.projectPath || useApp.getState().projects.find((p) => p.id === useApp.getState().activeProjectId)?.path

  const createTerm = async (): Promise<void> => {
    if (!cwd) return
    const id = `term-${Date.now().toString(36)}`
    const next: TermTab = { id, cwd, title: `终端 ${tabs.length + 1}` }
    setTabs((prev) => [...prev, next])
    setActiveId(id)
    setBuffers((prev) => ({ ...prev, [id]: '' }))
    try {
      await window.piStudio.terminal.create(id, cwd)
    } catch (error) {
      setBuffers((prev) => ({
        ...prev,
        [id]: `${prev[id] ?? ''}\n[无法启动终端] ${error instanceof Error ? error.message : String(error)}\n`
      }))
    }
  }

  useEffect(() => {
    const offData = window.piStudio.terminal.onData(({ id, data }) => {
      setBuffers((prev) => ({ ...prev, [id]: `${prev[id] ?? ''}${data}` }))
    })
    const offExit = window.piStudio.terminal.onExit(({ id, code }) => {
      setBuffers((prev) => ({ ...prev, [id]: `${prev[id] ?? ''}\n[进程已退出，code=${code ?? 0}]\n` }))
      setBusy((prev) => ({ ...prev, [id]: false }))
    })
    return () => {
      offData()
      offExit()
    }
  }, [])

  useEffect(() => {
    if (open && tabs.length === 0 && cwd) void createTerm()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cwd])

  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [buffers, activeId, tab])

  useEffect(() => {
    if (open && tabs.length > 0) inputRef.current?.focus()
  }, [open, activeId, tabs.length])

  const send = async (): Promise<void> => {
    if (!activeId || !input.trim()) return
    const line = input
    setInput('')
    setBusy((prev) => ({ ...prev, [activeId]: true }))
    await window.piStudio.terminal.write(activeId, `${line}\r\n`)
  }

  const closeTerm = async (id: string): Promise<void> => {
    await window.piStudio.terminal.kill(id)
    setTabs((prev) => {
      const rest = prev.filter((t) => t.id !== id)
      if (activeId === id) setActiveId(rest[rest.length - 1]?.id)
      return rest
    })
  }

  if (!open) return <></>

  const output = pane
    ? Object.values(pane.tools)
        .sort((a, b) => a.startedAt - b.startedAt)
        .map((tool) => {
          const head = `▸ ${tool.name} ${typeof tool.args.command === 'string' ? tool.args.command : tool.args.path ?? ''}`
          return `${head}\n${(tool.output || '').slice(0, 4000)}`
        })
        .join('\n\n')
    : ''

  return (
    <div className="bottom-panel">
      <div className="bp-head">
        <button className={cn('bp-tab', tab === 'terminal' && 'active')} onClick={() => setTab('terminal')}>
          <TerminalIcon size={12} /> 终端
        </button>
        <button className={cn('bp-tab', tab === 'output' && 'active')} onClick={() => setTab('output')}>
          输出
        </button>
        <span style={{ flex: 1 }} />
        {tab === 'terminal' && (
          <>
            {tabs.map((term) => (
              <button
                key={term.id}
                className={cn('bp-tab', activeId === term.id && 'active')}
                title={term.cwd}
                onClick={() => setActiveId(term.id)}
              >
                {shortPath(term.cwd, 18)}
                <X
                  size={10}
                  onClick={(event) => {
                    event.stopPropagation()
                    void closeTerm(term.id)
                  }}
                />
              </button>
            ))}
            <button className="icon-button tiny" title="新建终端" onClick={() => void createTerm()}>
              <Plus size={12} />
            </button>
            <button
              className="icon-button tiny"
              title="清屏"
              onClick={() => activeId && setBuffers((prev) => ({ ...prev, [activeId]: '' }))}
            >
              <Trash2 size={12} />
            </button>
          </>
        )}
        <button className="icon-button tiny" title="收起面板" onClick={() => toggleBottom(false)}>
          <ChevronUp size={13} />
        </button>
      </div>
      <div className="bp-body">
        {tab === 'terminal' ? (
          <>
            <div className="term" ref={bodyRef}>
              {activeId ? buffers[activeId] || `Pi Studio 终端 — ${tabs.find((t) => t.id === activeId)?.cwd ?? ''}\n` : '没有活动的终端会话。'}
            </div>
            <div className="term-input">
              <span className="term-prompt">❯</span>
              <input
                ref={inputRef}
                value={input}
                spellCheck={false}
                placeholder="输入命令后回车"
                disabled={!activeId || busy[activeId]}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void send()
                  if (event.key === 'c' && event.ctrlKey) {
                    setInput('')
                    if (activeId) void window.piStudio.terminal.write(activeId, '\u0003')
                  }
                }}
              />
            </div>
          </>
        ) : (
          <div className="term" ref={bodyRef}>
            {output || '当前对话还没有工具输出。'}
          </div>
        )}
      </div>
    </div>
  )
}
