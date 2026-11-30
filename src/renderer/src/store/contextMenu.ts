import { create } from 'zustand'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'

/** 右键菜单的一项；`separator` 项只画一条分割线 */
export interface ContextMenuItem {
  key: string
  label: string
  icon?: ReactNode
  /** 右侧说明文字，例如快捷键或当前状态 */
  hint?: string
  danger?: boolean
  disabled?: boolean
  onSelect: () => void | Promise<void>
}

export interface ContextMenuSeparator {
  key: string
  separator: true
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuSeparator

export interface ContextMenuState {
  x: number
  y: number
  /** 菜单顶部的说明，例如会话标题或文件路径 */
  title?: string
  items: ContextMenuEntry[]
}

interface ContextMenuStore {
  menu: ContextMenuState | null
  open: (menu: ContextMenuState) => void
  close: () => void
}

export const useContextMenu = create<ContextMenuStore>((set) => ({
  menu: null,
  open: (menu) => set({ menu }),
  close: () => set({ menu: null })
}))

type MenuTrigger = MouseEvent | ReactMouseEvent

/** 在鼠标位置打开菜单：调用方只需 `onContextMenu={(event) => openContextMenu(event, items)}` */
export function openContextMenu(event: MenuTrigger, items: ContextMenuEntry[], title?: string): void {
  event.preventDefault()
  event.stopPropagation()
  useContextMenu.getState().open({ x: event.clientX, y: event.clientY, items, title })
}

export function isMenuItem(entry: ContextMenuEntry): entry is ContextMenuItem {
  return !('separator' in entry)
}
