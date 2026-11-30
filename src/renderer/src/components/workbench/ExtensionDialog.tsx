import { useEffect, useMemo, useState } from 'react'
import { CircleHelp, MessageSquare, ShieldQuestion, SquarePen } from 'lucide-react'
import type { Pane } from '../../lib/view-types'
import { useApp } from '../../store/useApp'

/**
 * pi 扩展可通过 extension_ui_request 向宿主索取输入。
 * 支持的四种交互（见 pi dist/modes/rpc/rpc-types.d.ts）：
 *   select  -> { id, value }
 *   confirm -> { id, confirmed }
 *   input   -> { id, value }
 *   editor  -> { id, value }
 * 取消一律回 { id, cancelled: true }。
 */
export function ExtensionDialog({ pane }: { pane: Pane }): React.JSX.Element | null {
  const pending = pane.pendingUi
  const respondUi = useApp((s) => s.respondUi)
  const [value, setValue] = useState('')

  useEffect(() => {
    setValue(pending?.prefill ?? '')
  }, [pending?.id, pending?.prefill])

  const icon = useMemo(() => {
    if (!pending) return <CircleHelp size={14} />
    if (pending.method === 'confirm') return <ShieldQuestion size={14} />
    if (pending.method === 'select') return <CircleHelp size={14} />
    if (pending.method === 'editor') return <SquarePen size={14} />
    return <MessageSquare size={14} />
  }, [pending])

  if (!pending) return null

  const submit = (payload: Record<string, unknown>): void => {
    void respondUi(pane.id, { id: pending.id, ...payload })
  }

  const cancel = (): void => submit({ cancelled: true })

  return (
    <div
      className="ui-request"
      role="dialog"
      aria-modal="true"
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel()
      }}
    >
      <div className="ui-request-card">
        <div className="ui-request-head">
          <span style={{ color: 'var(--accent)', display: 'inline-flex' }}>{icon}</span>
          {pending.title || 'Pi 需要你的确认'}
        </div>

        {pending.message && <div className="ui-request-body">{pending.message}</div>}

        {pending.method === 'select' && (
          <div className="ui-options">
            {(pending.options ?? []).map((option, index) => (
              <button
                key={`${option}-${index}`}
                className="ui-option"
                autoFocus={index === 0}
                onClick={() => submit({ value: option })}
              >
                {option}
              </button>
            ))}
            {(!pending.options || pending.options.length === 0) && (
              <div className="ui-request-body" style={{ padding: 0 }}>
                该扩展没有提供可选项。
              </div>
            )}
          </div>
        )}

        {(pending.method === 'input' || pending.method === 'editor') && (
          <>
            {pending.method === 'editor' ? (
              <textarea
                className="ui-input"
                autoFocus
                value={value}
                spellCheck={false}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit({ value })
                }}
              />
            ) : (
              <input
                className="ui-input"
                style={{ minHeight: 34, fontFamily: 'var(--font-ui)', resize: 'none' }}
                autoFocus
                value={value}
                placeholder={pending.placeholder || '输入内容'}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submit({ value })
                }}
              />
            )}
          </>
        )}

        {pending.method === 'confirm' && <div style={{ height: 6 }} />}

        <div className="ui-request-foot">
          <button className="btn ghost sm" onClick={cancel}>
            取消
          </button>
          {(pending.method === 'input' || pending.method === 'editor') && (
            <button className="btn primary sm" onClick={() => submit({ value })}>
              提交
            </button>
          )}
          {pending.method === 'confirm' && (
            <>
              <button className="btn outline sm" onClick={() => submit({ confirmed: false })}>
                拒绝
              </button>
              <button className="btn primary sm" autoFocus onClick={() => submit({ confirmed: true })}>
                允许
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
