import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import type { LocalServiceStatus, ProviderConfig } from '@shared/types'
import { useApp } from '../../store/useApp'
import { cn } from '../../lib/utils'
import { ConfirmDialog } from '../ConfirmDialog'

interface Props {
  /** 当前模型所属的 provider；只有配置了本地服务启动脚本时才渲染 */
  provider?: ProviderConfig
  /** 当前模型显示名，用于确认弹窗 */
  modelLabel: string
}

/**
 * 输入框模型旁的连接状态控件：
 * - 已连接（绿）/ 未连接（红）/ 连接中（灰）
 * - 未连接时点击询问是否执行本地模型启动脚本，确认后直接启动
 */
export function ModelHealthChip({ provider, modelLabel }: Props): React.JSX.Element | null {
  const toast = useApp((s) => s.toast)
  const hasLocal = Boolean(provider?.local)
  const providerId = provider?.id
  const [status, setStatus] = useState<LocalServiceStatus | null>(null)
  const [starting, setStarting] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    setStatus(null)
    if (!providerId || !hasLocal) return
    let alive = true
    const tick = async (): Promise<void> => {
      if (busyRef.current) return
      try {
        const next = await window.piStudio.models.localStatus(providerId)
        if (alive) setStatus(next)
      } catch {
        // 单个探测失败不更新状态，下一轮继续
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), 6000)
    const off = window.piStudio.models.onLocalStatus((next) => {
      if (alive && next.providerId === providerId) setStatus(next)
    })
    return () => {
      alive = false
      clearInterval(timer)
      off()
    }
  }, [providerId, hasLocal])

  if (!provider || !provider.local) return null

  const local = provider.local
  const online = status?.online === true
  const startingNow = starting || status?.state === 'starting'
  const label = online ? '已连接' : startingNow ? '连接中…' : status ? '未连接' : '检测中…'
  const tone = online ? 'online' : startingNow ? 'starting' : status ? 'offline' : 'checking'
  const title = online
    ? `本地模型服务已连接${status?.pid ? `（PID ${status.pid}）` : ''}：${provider.baseUrl}`
    : startingNow
      ? '本地模型服务正在启动，请稍候…'
      : `本地模型服务未连接，点击启动：${local.script}`

  const start = async (): Promise<void> => {
    setPromptOpen(false)
    if (busyRef.current) return
    busyRef.current = true
    setStarting(true)
    try {
      const next = await window.piStudio.models.startLocal(provider.id)
      setStatus(next)
      if (next.online) toast('success', `本地模型「${provider.id}」已连接`)
      else toast('warning', next.error ?? '本地模型仍未就绪，可在模型配置中查看启动输出')
    } catch (error) {
      toast('error', `启动失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      busyRef.current = false
      setStarting(false)
    }
  }

  return (
    <>
      <button
        className={cn('composer-chip model-health', tone)}
        title={title}
        onClick={() => {
          if (online) {
            toast('info', `本地模型服务已连接${status?.pid ? ` · PID ${status.pid}` : ''}`)
            return
          }
          if (startingNow) {
            toast('info', '本地模型正在启动，请稍候…')
            return
          }
          setPromptOpen(true)
        }}
      >
        <span className="health-dot" />
        {label}
      </button>
      <ConfirmDialog
        open={promptOpen}
        title={`启动本地模型「${provider.id}」？`}
        description={
          <>
            当前模型 <b>{modelLabel}</b> 指向的本地服务未连接，是否立即执行启动脚本？
          </>
        }
        details={[
          { label: '模型', value: modelLabel },
          { label: '启动脚本', value: local.script },
          { label: '工作目录', value: local.cwd?.trim() || '默认（用户主目录）' },
          { label: '健康检查', value: provider.baseUrl }
        ]}
        note="脚本在后台无窗口执行，启动过程可能需要几十秒；输出会实时显示在「模型配置」的启动输出区域。"
        confirmLabel="启动模型"
        cancelLabel="取消"
        tone="default"
        confirmIcon={<Play size={12} />}
        onCancel={() => setPromptOpen(false)}
        onConfirm={() => void start()}
      />
    </>
  )
}
