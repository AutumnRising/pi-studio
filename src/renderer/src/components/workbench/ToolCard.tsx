import { useMemo, useState } from 'react'
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  FileCode2,
  FilePlus2,
  FolderSearch,
  Globe,
  Pencil,
  Search,
  Terminal,
  Wrench
} from 'lucide-react'
import { diffLines } from 'diff'
import type { ToolState } from '../../lib/view-types'
import { cn, diffStats, toolSummary } from '../../lib/utils'
import { useApp } from '../../store/useApp'
import { ImageGrid } from '../ImageGrid'

function toolIcon(name: string): React.ReactNode {
  if (name === 'bash') return <Terminal size={13} />
  if (name === 'read') return <BookOpen size={13} />
  if (name === 'edit') return <Pencil size={13} />
  if (name === 'write') return <FilePlus2 size={13} />
  if (name === 'grep') return <Search size={13} />
  if (name === 'find' || name === 'ls') return <FolderSearch size={13} />
  if (name === 'web_search' || name === 'fetch') return <Globe size={13} />
  if (name === 'read_file') return <FileCode2 size={13} />
  return <Wrench size={13} />
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, '')
}

function DiffBlock({ oldText, newText }: { oldText: string; newText: string }): React.JSX.Element {
  const parts = useMemo(() => diffLines(oldText, newText), [oldText, newText])
  return (
    <div className="diff-view" style={{ borderTop: 'none', maxHeight: 260 }}>
      {parts.map((part, index) => {
        const lines = part.value.split('\n')
        if (lines[lines.length - 1] === '') lines.pop()
        return lines.map((line, i) => (
          <div key={`${index}-${i}`} className={cn('diff-line', part.added && 'add', part.removed && 'del')}>
            <span className="sign">{part.added ? '+' : part.removed ? '-' : ' '}</span>
            <span className="text">{line}</span>
          </div>
        ))
      })}
    </div>
  )
}

export function ToolCard({ tool }: { tool: ToolState }): React.JSX.Element {
  const expandDefault = useApp((s) => s.settings.expandTools)
  const [open, setOpen] = useState(expandDefault)
  const summary = toolSummary(tool.name, tool.args)
  const output = stripAnsi(tool.output || '')
  const edits = Array.isArray((tool.args as any).edits) ? ((tool.args as any).edits as { oldText?: string; newText?: string }[]) : null
  const writeContent = typeof (tool.args as any).content === 'string' ? ((tool.args as any).content as string) : ''
  const command = typeof (tool.args as any).command === 'string' ? ((tool.args as any).command as string) : ''
  const path = typeof (tool.args as any).path === 'string' ? ((tool.args as any).path as string) : ''
  const duration = tool.durationMs !== undefined ? `${(tool.durationMs / 1000).toFixed(1)}s` : ''

  let body: React.ReactNode = null
  if (tool.name === 'bash') {
    body = (
      <div className="tool-body">
        {command && <div style={{ color: 'var(--text-faint)' }}>$ {command}</div>}
        {output || (tool.status === 'running' ? '等待输出…' : '（无输出）')}
      </div>
    )
  } else if (tool.name === 'edit' && edits && edits.length > 0) {
    body = (
      <>
        {edits.map((edit, index) => (
          <DiffBlock key={index} oldText={edit.oldText ?? ''} newText={edit.newText ?? ''} />
        ))}
        {output && <div className="tool-body">{output}</div>}
      </>
    )
  } else if (tool.name === 'write' && writeContent) {
    body = (
      <div className="diff-view" style={{ maxHeight: 260 }}>
        {writeContent.split('\n').slice(0, 120).map((line, index) => (
          <div key={index} className="diff-line add">
            <span className="sign">+</span>
            <span className="text">{line}</span>
          </div>
        ))}
      </div>
    )
  } else {
    body = (
      <div className="tool-body">
        {output ||
          (tool.status === 'running'
            ? '正在执行…'
            : path
              ? `已处理 ${path}`
              : JSON.stringify(tool.args ?? {}, null, 2).slice(0, 4000))}
      </div>
    )
  }

  const stats = tool.name === 'edit' && edits ? edits.reduce((acc, edit) => {
    const d = diffStats(`-${edit.oldText ?? ''}\n+${edit.newText ?? ''}`)
    return { added: acc.added + d.added, removed: acc.removed + d.removed }
  }, { added: 0, removed: 0 }) : null

  return (
    <div className={cn('tool-card', tool.status === 'running' && 'running', tool.status === 'error' && 'error')}>
      <div className="tool-head">
        <span className="tool-ico">{toolIcon(tool.name)}</span>
        <span className="tool-name">{tool.name}</span>
        <span className="tool-summary">{summary}</span>
        {stats && (
          <span className="tiny mono" style={{ flex: '0 0 auto', color: 'var(--text-faint)' }}>
            <span style={{ color: 'var(--git-added)' }}>+{stats.added}</span>{' '}
            <span style={{ color: 'var(--git-deleted)' }}>-{stats.removed}</span>
          </span>
        )}
        <span className="tool-status">
          {tool.status === 'running' && <span className="spinner" />}
          {tool.status === 'error' && <CircleAlert size={12} style={{ color: 'var(--red)' }} />}
          {tool.status === 'running' ? '运行中' : tool.status === 'error' ? '失败' : duration || '完成'}
        </span>
      </div>
      {tool.images?.length ? <ImageGrid images={tool.images} className="tool-images" /> : null}
      {open && body}
      <button className="tool-expand" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
        {open ? '收起详情' : '展开详情'}
      </button>
    </div>
  )
}
