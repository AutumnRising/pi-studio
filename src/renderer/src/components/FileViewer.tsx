import { useEffect, useMemo, useState } from 'react'
import { Check, ExternalLink, FileWarning, FolderSearch, PencilLine, RotateCcw, Save, X } from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  html: 'xml',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  go: 'go',
  sh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini'
}

export function FileViewer(): React.JSX.Element | null {
  const viewer = useApp((s) => s.fileViewer)
  const closeFile = useApp((s) => s.closeFile)
  const setFileContent = useApp((s) => s.setFileContent)
  const saveFile = useApp((s) => s.saveFile)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    setEditing(false)
  }, [viewer?.path])

  const dirty = Boolean(viewer && viewer.content !== viewer.original)
  const lines = useMemo(() => (viewer ? viewer.content.split('\n') : []), [viewer])

  if (!viewer) return null

  return (
    <div className="file-overlay" onMouseDown={() => !dirty && closeFile()}>
      <div className="file-modal" onMouseDown={(event) => event.stopPropagation()}>
        <div className="file-head">
          <span className="file-path" title={viewer.path}>
            {viewer.path}
          </span>
          {viewer.truncated && (
            <span className="chip chip-wait">
              <FileWarning size={10} /> 已截断
            </span>
          )}
          {dirty && <span className="chip chip-review">未保存</span>}
          <button className="btn ghost sm" title="在文件管理器中显示" onClick={() => void window.piStudio.app.showItemInFolder(viewer.path)}>
            <FolderSearch size={12} />
          </button>
          <button
            className={cn('btn ghost sm', editing && 'on')}
            title="编辑"
            disabled={viewer.binary}
            onClick={() => setEditing((prev) => !prev)}
          >
            <PencilLine size={12} />
            {editing ? '预览' : '编辑'}
          </button>
          {dirty && (
            <button className="btn ghost sm" title="还原" onClick={() => setFileContent(viewer.original)}>
              <RotateCcw size={12} />
            </button>
          )}
          <button className="btn primary sm" disabled={!dirty || viewer.saving} onClick={() => void saveFile()}>
            {viewer.saving ? <span className="spinner" /> : <Save size={12} />} 保存
          </button>
          <button className="icon-button tiny" title="关闭（Esc）" onClick={() => (dirty ? undefined : closeFile())}>
            <X size={14} />
          </button>
        </div>

        <div className="file-body">
          {viewer.loading ? (
            <div className="file-empty">
              <span className="spinner" /> 正在读取文件…
            </div>
          ) : viewer.binary ? (
            <div className="file-empty">该文件看起来是二进制，无法以文本方式预览。</div>
          ) : editing ? (
            <textarea
              className="file-editor"
              spellCheck={false}
              value={viewer.content}
              onChange={(event) => setFileContent(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 's' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault()
                  void saveFile()
                }
              }}
            />
          ) : (
            <div className="file-code">
              {lines.map((line, index) => (
                <div className="file-line" key={index}>
                  <span className="ln">{index + 1}</span>
                  <span className="lc">{line || ' '}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="file-foot">
          <span>
            {LANG_BY_EXT[viewer.path.split('.').pop()?.toLowerCase() ?? ''] ?? 'text'} · {lines.length} 行 ·{' '}
            {new Blob([viewer.content]).size} 字节
          </span>
          <span style={{ flex: 1 }} />
          {dirty ? (
            <span className="faint">
              <Check size={11} /> Ctrl+S 保存
            </span>
          ) : (
            <span className="faint">只读预览</span>
          )}
          <button className="btn ghost sm" onClick={() => void window.piStudio.app.openExternal(`file://${viewer.path}`)}>
            <ExternalLink size={11} /> 系统打开
          </button>
        </div>
      </div>
    </div>
  )
}
