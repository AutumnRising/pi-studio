import { useEffect, useRef, useState } from 'react'
import { Pencil } from 'lucide-react'

interface Props {
  open: boolean
  title: string
  label: string
  initial: string
  hint?: React.ReactNode
  maxLength?: number
  onSubmit: (name: string) => void
  onCancel: () => void
}

/**
 * 重命名对话框：项目与会话共用。
 * Enter 保存、Esc / 点击遮罩取消；输入框内的按键不再冒泡到全局快捷键。
 */
export function RenameDialog({
  open,
  title,
  label,
  initial,
  hint,
  maxLength = 120,
  onSubmit,
  onCancel
}: Props): React.JSX.Element | null {
  const [value, setValue] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setValue(initial)
    const timer = setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 30)
    return () => clearTimeout(timer)
  }, [open, initial])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onCancel])

  if (!open) return null

  const trimmed = value.trim()
  const submit = (): void => {
    if (trimmed) onSubmit(trimmed)
  }

  return (
    <div className="overlay center" onMouseDown={onCancel}>
      <div
        className="modal rename-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <span className="rename-ico">
            <Pencil size={14} />
          </span>
          <span className="modal-title">{title}</span>
        </div>
        <div className="modal-body">
          <label className="rename-label" htmlFor="rename-input">
            {label}
          </label>
          <div className="field">
            <input
              id="rename-input"
              ref={inputRef}
              value={value}
              maxLength={maxLength}
              placeholder="输入新名称"
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submit()
                }
              }}
            />
          </div>
          {hint && <p className="rename-hint">{hint}</p>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost sm" onClick={onCancel}>
            取消
          </button>
          <button className="btn primary sm" disabled={!trimmed} onClick={submit}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
