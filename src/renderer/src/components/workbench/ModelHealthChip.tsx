import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import type { LocalServiceStatus, ProviderConfig, ProviderProbe } from '@shared/types'
import { useApp } from '../../store/useApp'
import { cn } from '../../lib/utils'
import { ConfirmDialog } from '../ConfirmDialog'

interface Props {
  /** 当前模型所属的 provider */
  provider?: ProviderConfig
  /** 当前模型显示名，用于确认弹窗 */
  modelLabel: string
}

/** baseUrl 是否指向本机 / 局域网（这类地址探测成本低，可以常驻轮询） */
function isLocalEndpoint(baseUrl?: string): boolean {
  if (!baseUrl?.trim()) return false
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/gu, '').toLowerCase()
    if (host === 'localhost' || host === '::1' || host === 'host.docker.internal') return true
    if (host.startsWith('127.') || host === '0.0.0.0') return true
    if (host.endsWith('.local')) return true
    if (host.startsWith('192.168.') || host.startsWith('10.')) return true
    const cgnat = host.match(/^172\.(\d+)\./u)
    if (cgnat && Number(cgnat[1]) >= 16 && Number(cgnat[1]) <= 31) return true
    return false
  } catch {
    return false
  }
}

/**
 * 输入框模型旁的连接状态控件：
 * - 配了启动脚本的 provider：未连接时点击询问是否执行启动脚本
 * - 只是本机 / 局域网的 endpoint：直接探测，点击重新检测
 * 云端 API 不常驻轮询（避免无谓请求），连接测试在「模型配置」页
 */
export function ModelHealthChip({ provider, modelLabel }: Props): React.JSX.Element | null {
  const toast = useApp((s) => s.toast)
  const providerId = provider?.id
  const script = provider?.local
  const probeMode = !script && isLocalEndpoint(provider?.baseUrl)
  const [status, setStatus] = useState<LocalServiceStatus | null>(null)
  const [probe, setProbe] = useState<ProviderProbe | null>(null)
  const [starting, setStarting] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    setStatus(null)
    setProbe(null)
    if (!providerId || (!script && !probeMode)) return
    let alive = true
    const tick = async (): Promise<void> => {
      if (busyRef.current) return
      try {
        if (script) {
          const next = await window.piStudio.models.localStatus(providerId)
          if (alive) setStatus(next)
        } else {
          const next = await window.piStudio.models.probe(providerId)
          if (alive) setProbe(next)
        }
      } catch {
        // 单个探测失败不更新状态，下一轮继续
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), script ? 6_000 : 10_000)
    const off = script
      ? window.piStudio.models.onLocalStatus((next) => {
          if (alive && next.providerId === providerId) setStatus(next)
        })
      : undefined
    return () => {
      alive = false
      clearInterval(timer)
      off?.()
    }
  }, [providerId, script, probeMode])

  if (!provider) return null
  if (!script && !probeMode) return null

  const online = script ? status?.online === true : probe?.ok === true
  const startingNow = starting || status?.state === 'starting'
  const settled = script ? Boolean(status) : Boolean(probe)
  const label = online ? '已连接' : startingNow ? '连接中…' : settled ? '未连接' : '检测中…'
  const tone = online ? 'online' : startingNow ? 'starting' : settled ? 'offline' : 'checking'
  const failure = !online && probe?.error && !probe.ok ? probe.error : ''
  const title = online
    ? script
      ? `本地模型服务已连接${status?.pid ? `（PID ${status.pid}）` : ''}：${provider.baseUrl}`
      : `模型服务可达${probe?.latencyMs ? ` · ${probe.latencyMs} ms` : ''}：${provider.baseUrl}`
    : startingNow
      ? '本地模型服务正在启动，请稍候…'
      : script
        ? `本地模型服务未连接，点击启动：${script.script}`
        : `未连接${failure ? `：${failure}` : ''}（点击重新检测）`

  const recheck = async (): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const next = await window.piStudio.models.probe(provider.id)
      setProbe(next)
      if (next.ok) toast('success', `连接正常${next.latencyMs ? ` · ${next.latencyMs} ms` : ''}`)
      else toast('error', next.error ?? '连接失败')
    } catch (error) {
      toast('error', `检测失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      busyRef.current = false
    }
  }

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
          if (!script) {
            void recheck()
            return
          }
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
      {script && (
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
            { label: '启动脚本', value: script.script },
            { label: '工作目录', value: script.cwd?.trim() || '默认（用户主目录）' },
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
      )}
    </>
  )
}
