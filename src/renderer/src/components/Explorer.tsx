import { useEffect, useState } from 'react'
import { ChevronRight, Copy, File, FileCode2, FileText, Folder, FolderOpen, Image as ImageIcon, RefreshCw } from 'lucide-react'
import type { DirEntry } from '@shared/types'
import { cn } from '../lib/utils'
import { useApp } from '../store/useApp'
import { openContextMenu, type ContextMenuEntry } from '../store/contextMenu'

function fileIcon(name: string): React.ReactNode {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico'].includes(ext)) return <ImageIcon size={13} />
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'css', 'scss', 'html', 'vue', 'svelte'].includes(ext))
    return <FileCode2 size={13} />
  if (['json', 'yaml', 'yml', 'toml', 'md', 'txt', 'log', 'lock'].includes(ext)) return <FileText size={13} />
  return <File size={13} />
}

function TreeNode({ entry, depth, root }: { entry: DirEntry; depth: number; root: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<DirEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  const openFile = useApp((s) => s.openFile)
  const toast = useApp((s) => s.toast)

  const loadChildren = async (): Promise<void> => {
    setLoading(true)
    try {
      setChildren(await window.piStudio.files.listDir(entry.path))
    } catch {
      setChildren([])
    } finally {
      setLoading(false)
    }
  }

  const toggle = async (): Promise<void> => {
    if (!entry.isDir) {
      await openFile(entry.path, root)
      return
    }
    const next = !open
    setOpen(next)
    if (next && children === null) await loadChildren()
  }

  return (
    <>
      <button
        className="tree-row"
        style={{ paddingLeft: 6 + depth * 12 }}
        title={entry.path}
        onClick={() => void toggle()}
        onContextMenu={(event) =>
          openContextMenu(
            event,
            [
              {
                key: 'open',
                label: entry.isDir ? (open ? '收起文件夹' : '展开文件夹') : '在编辑器中打开',
                icon: entry.isDir ? <FolderOpen size={13} /> : <FileText size={13} />,
                onSelect: () => void toggle()
              },
              {
                key: 'show-item',
                label: '在文件管理器中显示',
                icon: <FolderOpen size={13} />,
                onSelect: () => void window.piStudio.app.showItemInFolder(entry.path)
              },
              {
                key: 'copy-path',
                label: '复制完整路径',
                icon: <Copy size={13} />,
                onSelect: () => {
                  void window.piStudio.clipboard.write(entry.path)
                  toast('success', '已复制路径')
                }
              },
              ...(entry.isDir
                ? [
                    { key: 'sep', separator: true as const },
                    {
                      key: 'refresh',
                      label: '刷新此目录',
                      icon: <RefreshCw size={13} />,
                      onSelect: async () => {
                        setOpen(true)
                        await loadChildren()
                      }
                    }
                  ]
                : [])
            ] as ContextMenuEntry[],
            entry.name
          )
        }
      >
        <span className={cn('tree-chevron', open && 'open')}>
          {entry.isDir ? <ChevronRight size={11} /> : <span style={{ width: 11 }} />}
        </span>
        <span className="tree-ico" style={{ color: entry.isDir ? 'var(--text-3)' : 'var(--text-faint)' }}>
          {entry.isDir ? open ? <FolderOpen size={13} /> : <Folder size={13} /> : fileIcon(entry.name)}
        </span>
        <span className="tree-name">{entry.name}</span>
      </button>
      {open && (
        <div>
          {loading && <div className="tree-loading" style={{ paddingLeft: 26 + depth * 12 }}>加载中…</div>}
          {children?.map((child) => (
            <TreeNode key={child.path} entry={child} depth={depth + 1} root={root} />
          ))}
          {children?.length === 0 && <div className="tree-loading" style={{ paddingLeft: 26 + depth * 12 }}>空目录</div>}
        </div>
      )}
    </>
  )
}

export function Explorer({ root }: { root: string }): React.JSX.Element {
  const [entries, setEntries] = useState<DirEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    window.piStudio.files
      .listDir(root)
      .then((list) => {
        if (alive) setEntries(list)
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [root, version])

  return (
    <div className="explorer">
      <div className="explorer-head">
        <span className="explorer-title">资源管理器</span>
        <button className="icon-button tiny" title="刷新" onClick={() => setVersion((v) => v + 1)}>
          <RefreshCw size={12} />
        </button>
      </div>
      <div className="tree">
        {loading && <div className="tree-loading" style={{ paddingLeft: 12 }}>正在读取目录…</div>}
        {error && <div className="tree-error">{error}</div>}
        {!loading && !error && entries.map((entry) => <TreeNode key={entry.path} entry={entry} depth={0} root={root} />)}
      </div>
    </div>
  )
}
