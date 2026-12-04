import { useEffect } from 'react'
import { ClipboardPaste, Copy, Scissors, TextCursorInput } from 'lucide-react'
import { openContextMenu, type ContextMenuEntry } from '../store/contextMenu'

/**
 * 全局右键菜单：补齐「文本区域复制 / 输入框粘贴」。
 *
 * Electron 默认不弹系统右键菜单，所以在没有单独处理 contextmenu 的地方（对话正文、
 * 工具输出、思考过程、上下文文档、文件预览……）右键是没反应的，输入框也只能用 Ctrl+V。
 * 这里挂一个 document 级监听兜住所有没被组件自己接管的位置：
 *   - 可编辑元素：剪切 / 复制 / 粘贴 / 全选
 *   - 只读文本：复制选中 / 复制整段
 * 组件自己调用过 openContextMenu（消息气泡、侧栏、项目菜单等）的事件已经 preventDefault，
 * 这里直接跳过，不会叠两层菜单。
 */

const EDITABLE_SELECTOR = [
  'textarea',
  'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"])',
  '[contenteditable=""]',
  '[contenteditable="true"]'
].join(', ')

/** 只读文本时用来找「整段」的容器；找不到就退回鼠标所在元素 */
const BLOCK_SELECTOR = [
  '.md',
  '.msg-body',
  '.thinking-text',
  '.tool-output',
  '.doc-body',
  '.doc-preview',
  '.file-body',
  'pre',
  'code',
  'blockquote',
  'td',
  'li',
  'p'
].join(', ')

function selectedTextIn(element: HTMLElement | null): string {
  // input / textarea 的选区不会出现在 window.getSelection() 里，得从元素上读
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    const start = element.selectionStart ?? 0
    const end = element.selectionEnd ?? 0
    return end > start ? element.value.slice(start, end) : ''
  }
  return window.getSelection()?.toString() ?? ''
}

function blockTextOf(target: HTMLElement): string {
  const block = target.closest<HTMLElement>(BLOCK_SELECTOR) ?? target
  const text = block instanceof HTMLTextAreaElement ? block.value : block.innerText || block.textContent || ''
  return text.trim()
}

function shortHint(text: string): string {
  return `${text.length} 字`
}

export function useTextContextMenu(): void {
  useEffect(() => {
    const edit = (action: 'cut' | 'copy' | 'paste' | 'selectAll'): void => {
      void window.piStudio.edit.command(action).catch((error: unknown) => {
        console.error('[context-menu]', action, error)
      })
    }

    const copy = (text: string): void => {
      void window.piStudio.clipboard.write(text).catch((error: unknown) => {
        console.error('[context-menu] copy', error)
      })
    }

    const onContextMenu = (event: MouseEvent): void => {
      // 组件自己处理过（消息气泡、侧栏、项目菜单…）就不再重复弹
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (!target) return

      const editable = target.closest<HTMLElement>(EDITABLE_SELECTOR)
      const selected = selectedTextIn(editable).trim()
      const items: ContextMenuEntry[] = []

      if (editable) {
        const focusBack = (): void => {
          // 点菜单项时焦点会跑到按钮上，粘贴/全选前要先还给输入框
          editable.focus()
        }
        if (selected) {
          items.push({
            key: 'cut',
            label: '剪切',
            icon: <Scissors size={13} />,
            hint: shortHint(selected),
            onSelect: () => {
              focusBack()
              edit('cut')
            }
          })
          items.push({
            key: 'copy',
            label: '复制',
            icon: <Copy size={13} />,
            hint: shortHint(selected),
            onSelect: () => copy(selected)
          })
        }
        items.push({
          key: 'paste',
          label: '粘贴',
          icon: <ClipboardPaste size={13} />,
          onSelect: () => {
            focusBack()
            edit('paste')
          }
        })
        items.push({
          key: 'selectAll',
          label: '全选',
          icon: <TextCursorInput size={13} />,
          onSelect: () => {
            focusBack()
            edit('selectAll')
          }
        })
      } else {
        const block = blockTextOf(target)
        if (selected) {
          items.push({
            key: 'copy-selection',
            label: '复制选中文字',
            icon: <Copy size={13} />,
            hint: shortHint(selected),
            onSelect: () => copy(selected)
          })
        }
        if (block && block !== selected) {
          items.push({
            key: 'copy-block',
            label: selected ? '复制整段' : '复制这段文字',
            icon: <Copy size={13} />,
            hint: shortHint(block),
            onSelect: () => copy(block)
          })
        }
      }

      if (!items.length) return
      openContextMenu(event, items)
    }

    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [])
}
