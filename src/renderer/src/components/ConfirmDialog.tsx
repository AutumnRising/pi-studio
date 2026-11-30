import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { cn } from '../lib/utils'

export interface ConfirmDetail {
  label: string
  value: string
}

interface Props {
  open: boolean
  title: string
  description?: React.ReactNode
  details?: ConfirmDetail[]
  note?: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'default'
  confirmIcon?: React.ReactNode
  onCancel: () => void
  onConfirm: () => void
}

/**
 * 通用确认对话框：遮罩 + 卡片，Esc / 点击遮罩 / 取消 都只关闭，
 * 不会执行任何写操作；危险操作使用红色主按钮。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  details,
  note,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'danger',
  confirmIcon,
  onCancel,
  onConfirm
}: Props): React.JSX.Element | null {
  // 第二步刚出现时短暂禁用确认键，避免连点两次直接跳过“二次确认”
  const [armed, setArmed] = useState(true)

  useEffect(() => {
    if (!open) return
    setArmed(false)
    const timer = setTimeout(() => setArmed(true), 260)
    return () => clearTimeout(timer)
  }, [open, title])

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

  return (
    <div className="overlay center" onMouseDown={onCancel}>
      <div
        className="modal confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <span className={cn('confirm-ico', tone === 'danger' && 'danger')}>
            <AlertTriangle size={15} />
          </span>
          <span className="modal-title">{title}</span>
        </div>
        <div className="modal-body">
          {description && <p className="confirm-desc">{description}</p>}
          {details && details.length > 0 && (
            <div className="confirm-details">
              {details.map((row) => (
                <div className="confirm-row" key={row.label}>
                  <span className="confirm-k">{row.label}</span>
                  <span className="confirm-v" title={row.value}>
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          )}
          {note && <p className="confirm-note">{note}</p>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost sm" onClick={onCancel} autoFocus>
            {cancelLabel}
          </button>
          <button
            className={cn('btn sm', tone === 'danger' ? 'danger-solid' : 'primary')}
            disabled={!armed}
            onClick={onConfirm}
          >
            {confirmIcon}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
