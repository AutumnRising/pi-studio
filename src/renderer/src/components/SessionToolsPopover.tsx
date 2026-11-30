import { useEffect, useMemo, useRef } from 'react'
import { RotateCcw, Wrench, X } from 'lucide-react'
import type { SessionSummary } from '@shared/types'
import { useApp } from '../store/useApp'
import { cn, pathKey } from '../lib/utils'
import { Switch } from './Switch'

interface Props {
  session: SessionSummary
  /** 触发按钮的位置，用于把面板贴在对应会话行旁 */
  anchor: DOMRect
  onClose: () => void
}

const PANEL_WIDTH = 306
const PANEL_MAX_HEIGHT = 448

/**
 * 单个会话的工具配置面板。
 * 总开关关闭时不保存任何记录，pi 启动沿用全局工具设置；
 * 开启后保存该会话的内置工具集合，只作用于这一个会话。
 */
export function SessionToolsPopover({ session, anchor, onClose }: Props): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const tools = useApp((s) => s.tools)
  const panes = useApp((s) => s.panes)
  const setSessionTools = useApp((s) => s.setSessionTools)
  const reloadPane = useApp((s) => s.reloadPane)
  const panelRef = useRef<HTMLDivElement>(null)

  const key = pathKey(session.file)
  const profile = settings.sessionTools?.[key]
  const enabled = Boolean(profile?.enabled)
  const defaultNames = useMemo(() => tools.filter((tool) => tool.enabled).map((tool) => tool.name), [tools])
  const selected = useMemo(
    () => new Set(profile?.enabled ? profile.tools : defaultNames),
    [profile, defaultNames]
  )
  const pane = panes.find((entry) => entry.sessionFile && pathKey(entry.sessionFile) === key)

  const left = Math.max(8, Math.min(anchor.left + 4, window.innerWidth - PANEL_WIDTH - 8))
  const below = anchor.bottom + 6
  // 下方放不下时翻到触发按钮上方，避免面板被窗口裁掉
  const top =
    below + PANEL_MAX_HEIGHT > window.innerHeight - 8 ? Math.max(8, anchor.top - PANEL_MAX_HEIGHT - 6) : below

  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      // 触发按钮自己负责开/关，避免先被这里关掉又被 click 重新打开
      if ((event.target as HTMLElement).closest('.session-tool')) return
      if (!panelRef.current?.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const save = (nextEnabled: boolean, names: string[]): void => {
    void setSessionTools(session.file, nextEnabled, names)
  }

  const toggleTool = (name: string, next: boolean): void => {
    const names = new Set(selected)
    if (next) names.add(name)
    else names.delete(name)
    save(true, [...names])
  }

  return (
    <div
      className="session-tools-pop"
      ref={panelRef}
      style={{ left, top, width: PANEL_WIDTH, maxHeight: `min(${PANEL_MAX_HEIGHT}px, calc(100vh - 24px))` }}
      role="dialog"
      aria-label="会话工具配置"
    >
      <div className="stp-head">
        <Wrench size={12} />
        <span className="stp-title">会话工具</span>
        <span className="stp-session" title={session.title}>
          {session.title}
        </span>
        <button className="icon-button tiny" title="关闭" onClick={onClose}>
          <X size={12} />
        </button>
      </div>

      <div className="stp-toggle">
        <div className="stp-toggle-main">
          <div className="stp-toggle-title">为此会话单独配置工具</div>
          <div className="stp-toggle-sub">
            {enabled ? `已启用 · ${selected.size} 个工具` : `关闭时使用全局默认（${defaultNames.length} 个）`}
          </div>
        </div>
        <Switch
          size="sm"
          checked={enabled}
          label="会话工具开关"
          title={enabled ? '关闭后该会话回落到全局默认工具' : '开启后可单独选择该会话使用的工具'}
          onChange={(next) => save(next, next ? defaultNames : [])}
        />
      </div>

      {enabled ? (
        <>
          <div className="stp-actions">
            <button className="stp-link" onClick={() => save(true, tools.map((tool) => tool.name))}>
              全选
            </button>
            <button className="stp-link" onClick={() => save(true, [])}>
              全不选
            </button>
            <button className="stp-link" onClick={() => save(true, defaultNames)}>
              跟随默认
            </button>
            <span className="stp-count">
              {selected.size}/{tools.length}
            </span>
          </div>
          <div className="stp-list">
            {tools.map((tool) => (
              <div className={cn('stp-item', tool.source === 'extension' && !settings.enablePlugins && 'disabled')} key={tool.name}>
                <span className="stp-name mono" title={tool.description}>
                  {tool.name}
                </span>
                <span className="stp-tag">{tool.tag}</span>
                <Switch
                  size="sm"
                  checked={selected.has(tool.name)}
                  disabled={tool.source === 'extension' && !settings.enablePlugins}
                  label={`${tool.name} 开关`}
                  title={
                    tool.source === 'extension' && !settings.enablePlugins
                      ? '插件总开关已关闭，该工具不会加载'
                      : tool.description
                  }
                  onChange={(next) => toggleTool(tool.name, next)}
                />
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="stp-defaults">
          <span className="stp-defaults-label">全局默认</span>
          {defaultNames.length > 0 ? (
            <span className="mono">{defaultNames.join('、')}</span>
          ) : (
            <span>未启用任何内置工具</span>
          )}
        </div>
      )}

      <div className="stp-foot">
        <p className="stp-note">
          只调整 pi 的内置工具；插件与 MCP 工具仍由能力开关控制。修改后需重新加载对话生效。
        </p>
        {pane ? (
          <button
            className="btn primary sm"
            disabled={pane.streaming}
            title={pane.streaming ? '正在生成，结束后可重新加载' : '重启该会话的 pi 进程并应用当前工具配置'}
            onClick={() => {
              void reloadPane(pane.id)
              onClose()
            }}
          >
            <RotateCcw size={11} /> 重新加载对话
          </button>
        ) : (
          <p className="stp-note dim">该会话尚未打开，下次打开时生效。</p>
        )}
      </div>
    </div>
  )
}
