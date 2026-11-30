import {
  ArrowUpDown,
  Brain,
  Command,
  Copy,
  CornerDownLeft,
  Cpu,
  Eraser,
  FileText,
  Gauge,
  History,
  Package,
  Plus,
  RefreshCw,
  Search,
  Slash,
  Sparkles,
  Square
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { CommandSection, CommandSpec } from '../../lib/commands'
import { COMMAND_GROUP_LABEL, flattenSections } from '../../lib/commands'
import { cn } from '../../lib/utils'

const ICONS: Record<string, LucideIcon> = {
  sparkles: Sparkles,
  refresh: RefreshCw,
  plus: Plus,
  cpu: Cpu,
  brain: Brain,
  gauge: Gauge,
  copy: Copy,
  eraser: Eraser,
  square: Square,
  history: History,
  package: Package,
  file: FileText,
  command: Command
}

interface Props {
  sections: CommandSection[]
  query: string
  activeIndex: number
  onPick: (command: CommandSpec) => void
  onHighlight: (index: number) => void
  emptyHint?: string
  search?: {
    autoFocus?: boolean
    onChange: (value: string) => void
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  }
}

function Name({ name, query }: { name: string; query: string }): React.JSX.Element {
  const q = query.trim().toLowerCase()
  if (!q || !name.toLowerCase().startsWith(q)) return <span className="command-name">/{name}</span>
  return (
    <span className="command-name">
      /<b>{name.slice(0, q.length)}</b>
      {name.slice(q.length)}
    </span>
  )
}

export function CommandMenu({
  sections,
  query,
  activeIndex,
  onPick,
  onHighlight,
  emptyHint,
  search
}: Props): React.JSX.Element {
  const flat = flattenSections(sections)
  const active = flat[activeIndex]
  let cursor = -1

  return (
    <div className="popover command-menu" role="listbox" aria-label="命令面板">
      {search && (
        <div className="popover-search">
          <Search size={12} />
          <input
            autoFocus={search.autoFocus}
            placeholder="搜索命令…"
            value={query}
            onChange={(event) => search.onChange(event.target.value)}
            onKeyDown={search.onKeyDown}
          />
          <Slash size={11} />
        </div>
      )}
      <div className="command-menu-head">
        <span>命令面板</span>
        <span className="faint">{query.trim() ? '匹配输入' : '输入字母筛选'}</span>
      </div>
      {sections.map((section) => (
        <div className="command-section" key={section.id}>
          <div className="popover-head">{section.label}</div>
          {section.items.length === 0 && section.empty && <div className="command-empty small">{section.empty}</div>}
          {section.items.map((command) => {
            cursor += 1
            const index = cursor
            const Icon = ICONS[command.icon] ?? Command
            return (
              <button
                key={`${section.id}-${command.name}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={cn('popover-item command-item', index === activeIndex && 'selected')}
                onMouseEnter={() => onHighlight(index)}
                onClick={() => onPick(command)}
              >
                <Icon size={13} />
                <Name name={command.name} query={query} />
                <span className="command-title">{command.title}</span>
                <span className="pi-meta">{COMMAND_GROUP_LABEL[command.group]}</span>
              </button>
            )
          })}
        </div>
      ))}
      {flat.length === 0 && <div className="command-empty">{emptyHint ?? '没有匹配的命令，按 Esc 关闭'}</div>}
      <div className="command-menu-foot">
        {active ? (
          <span className="command-desc">{active.description}</span>
        ) : (
          <span className="command-desc">试试 compact / model / reload</span>
        )}
        <span className="command-keys">
          <ArrowUpDown size={10} /> ↑↓
          <CornerDownLeft size={10} /> Enter
        </span>
      </div>
    </div>
  )
}
