import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../lib/utils'
import { isMenuItem, useContextMenu, type ContextMenuItem } from '../store/contextMenu'

const EDGE = 8

/**
 * 全局右键菜单宿主：挂在 App 根部，菜单通过 portal 渲染到 body，
 * 避免被侧栏、消息区的 overflow 裁剪。位置超出视口时向左/向上翻转。
 */
export function ContextMenuHost(): React.JSX.Element | null {
  const menu = useContextMenu((s) => s.menu)
  const close = useContextMenu((s) => s.close)
  const ref = useRef<HTMLDivElement>(null)
  const activeRef = useRef<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [layout, setLayout] = useState<{ left: number; top: number; ready: boolean }>({
    left: 0,
    top: 0,
    ready: false
  })

  const selectable = useMemo(
    () => (menu?.items ?? []).filter((entry): entry is ContextMenuItem => isMenuItem(entry) && !entry.disabled),
    [menu]
  )

  const run = useCallback(
    (item: ContextMenuItem): void => {
      if (item.disabled) return
      close()
      try {
        const result = item.onSelect()
        if (result instanceof Promise) result.catch((error: unknown) => console.error('[context-menu]', error))
      } catch (error) {
        console.error('[context-menu]', error)
      }
    },
    [close]
  )

  useLayoutEffect(() => {
    if (!menu) {
      setLayout({ left: 0, top: 0, ready: false })
      return
    }
    setActive(null)
    activeRef.current = null
    setLayout((prev) => ({ ...prev, ready: false }))
    const element = ref.current
    if (!element) return
    // 用布局尺寸而不是 getBoundingClientRect：入场动画的 scale 会让后者偏小
    const width = element.offsetWidth
    const height = element.offsetHeight
    let left = menu.x
    let top = menu.y
    if (left + width > window.innerWidth - EDGE) left = Math.max(EDGE, menu.x - width)
    if (top + height > window.innerHeight - EDGE) top = Math.max(EDGE, menu.y - height)
    setLayout({ left, top, ready: true })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const onDown = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) close()
    }
    const move = (step: number): void => {
      if (selectable.length === 0) return
      const index = selectable.findIndex((item) => item.key === activeRef.current)
      const next =
        index < 0
          ? step > 0
            ? 0
            : selectable.length - 1
          : (index + step + selectable.length) % selectable.length
      activeRef.current = selectable[next].key
      setActive(selectable[next].key)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        move(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (event.key === 'Enter') {
        const item = selectable.find((entry) => entry.key === activeRef.current)
        if (!item) return
        event.preventDefault()
        run(item)
      }
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('wheel', close, { passive: true, capture: true })
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('wheel', close, { capture: true })
    }
  }, [menu, close, run, selectable])

  if (!menu) return null

  return createPortal(
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      aria-label={menu.title ?? '上下文菜单'}
      style={{ left: layout.left, top: layout.top, visibility: layout.ready ? 'visible' : 'hidden' }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {menu.title && (
        <div className="ctx-title" title={menu.title}>
          {menu.title}
        </div>
      )}
      {menu.items.map((entry) =>
        !isMenuItem(entry) ? (
          <div key={entry.key} className="ctx-sep" role="separator" />
        ) : (
          <button
            key={entry.key}
            type="button"
            role="menuitem"
            className={cn('ctx-item', entry.danger && 'danger', entry.disabled && 'disabled', active === entry.key && 'active')}
            disabled={entry.disabled}
            onMouseEnter={() => {
              activeRef.current = entry.key
              setActive(entry.key)
            }}
            onClick={() => run(entry)}
          >
            <span className="ctx-ico">{entry.icon}</span>
            <span className="ctx-label">{entry.label}</span>
            {entry.hint && <span className="ctx-hint">{entry.hint}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  )
}
