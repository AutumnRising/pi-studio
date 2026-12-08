import { useEffect, useMemo, useRef, useState } from 'react'
import type { RemoteApkStatus, RemoteConfig, RemoteDownloadState, RemoteStatus, SakuraPanel } from '@shared/types'
import {
  AppWindow,
  CalendarCheck,
  Check,
  CircleAlert,
  Command,
  ExternalLink,
  FileCode2,
  Info,
  Keyboard,
  LayoutPanelLeft,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Scale,
  QrCode,
  Download,
  Copy,
  Trash2,
  Link2,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Terminal,
  Type,
  Wifi
} from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'

type Section = 'appearance' | 'conversation' | 'runtime' | 'panels' | 'window' | 'remote' | 'about'

const NAV: { key: Section; label: string; icon: React.ReactNode }[] = [
  { key: 'appearance', label: '外观', icon: <Palette size={13} /> },
  { key: 'conversation', label: '对话与输入', icon: <Type size={13} /> },
  { key: 'runtime', label: 'pi 运行时', icon: <Terminal size={13} /> },
  { key: 'panels', label: '面板布局', icon: <LayoutPanelLeft size={13} /> },
  { key: 'window', label: '窗口与托盘', icon: <AppWindow size={13} /> },
  { key: 'remote', label: '手机接入', icon: <Smartphone size={13} /> },
  { key: 'about', label: '关于与许可', icon: <Info size={13} /> }
]

const LICENSE_TEXT = `Pi Studio — 桌面端 Pi 编码智能体工作台
Copyright (c) 2026 Pi Studio contributors

本程序以 MIT 许可证发布。它的窗口布局与设计语言参考了开源项目 OMP Studio
(https://github.com/the-snowpear/omp-studio, MIT)，并在其基础上为本机 pi
运行时重新实现；同时遵循 oh-my-pi 与 pi-coding-agent 的 MIT 许可。

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

素材说明：本项目不使用 OMP Studio 的图标、名称或任何品牌素材。
界面中的 π 标识、渐变配色与所有图标均为原创或来自 lucide-react (ISC)。`

function fmtSize(value: number): string {
  if (!value) return '0 B'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function RemoteCard(): React.JSX.Element {
  const toast = useApp((s) => s.toast)
  const [status, setStatus] = useState<RemoteStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<RemoteDownloadState | null>(null)
  const [downloadError, setDownloadError] = useState('')
  const [port, setPort] = useState('8787')
  const [customUrl, setCustomUrl] = useState('')
  const [fixedUrl, setFixedUrl] = useState('')
  const [tunnelToken, setTunnelToken] = useState('')
  const [ngrokDomain, setNgrokDomain] = useState('')
  const [ngrokToken, setNgrokToken] = useState('')
  const [sakuraToken, setSakuraToken] = useState('')
  const [sakuraUrl, setSakuraUrl] = useState('')
  const [sakuraPanel, setSakuraPanel] = useState<SakuraPanel | null>(null)
  const [sakuraBusy, setSakuraBusy] = useState(false)
  const [signinAt, setSigninAt] = useState('09:30')
  const [apk, setApk] = useState<RemoteApkStatus | null>(null)
  const [apkBusy, setApkBusy] = useState(false)
  const inited = useRef(false)

  useEffect(() => {
    let alive = true
    void window.piStudio.remote.status().then((next) => {
      if (alive) setStatus(next)
    })
    const off = window.piStudio.remote.onStatus((next) => {
      if (alive) setStatus(next)
    })
    const offDownload = window.piStudio.remote.onDownload((next) => {
      if (alive) setProgress(next.active ? next : null)
    })
    // 手机包与桌面端分开更新，这里只拿当前提供的那份版本，不联网
    void window.piStudio.remote.apkStatus().then((next) => {
      if (alive) setApk(next)
    })
    return () => {
      alive = false
      off()
      offDownload()
    }
  }, [])

  useEffect(() => {
    if (!status || inited.current) return
    inited.current = true
    setPort(String(status.config.port))
    setCustomUrl(status.config.customUrl)
    setFixedUrl(status.config.fixedUrl)
    setTunnelToken(status.config.tunnelToken)
    setNgrokDomain(status.config.ngrokDomain)
    setNgrokToken(status.config.ngrokToken)
    setSakuraToken(status.config.sakuraToken)
    setSakuraUrl(status.config.sakuraUrl)
    setSigninAt(status.config.sakuraSigninAt)
    void window.piStudio.remote
      .sakuraStatus(false)
      .then((panel) => {
        if (inited.current) setSakuraPanel(panel)
      })
      .catch(() => undefined)
  }, [status])

  useEffect(() => {
    const off = window.piStudio.remote.onSakura((panel) => setSakuraPanel(panel))
    return () => off()
  }, [])

  const run = async (fn: () => Promise<RemoteStatus>, message?: string): Promise<void> => {
    setBusy(true)
    try {
      const next = await fn()
      setStatus(next)
      if (next.error) toast('error', next.error)
      else if (message) toast('success', message)
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const checkApk = async (): Promise<void> => {
    setApkBusy(true)
    try {
      const next = await window.piStudio.remote.apkCheck()
      setApk(next)
      if (next.error) toast('error', next.error)
      else if (next.hasUpdate) toast('success', `手机端有新版 ${next.latest?.versionName}`)
      else toast('success', '手机安装包已是最新')
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setApkBusy(false)
    }
  }

  const updateApk = async (): Promise<void> => {
    setApkBusy(true)
    try {
      const result = await window.piStudio.remote.apkDownload()
      if (!result.ok) {
        toast('error', result.error || '下载失败')
        return
      }
      setApk(await window.piStudio.remote.apkStatus())
      toast('success', `手机安装包已更新到 ${result.version}；手机上点「检查更新」就能装新版，桌面端不用重装`)
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setApkBusy(false)
    }
  }

  const resetApk = async (): Promise<void> => {
    setApkBusy(true)
    try {
      setApk(await window.piStudio.remote.apkReset())
      toast('success', '已改回安装包里那份')
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setApkBusy(false)
    }
  }

  const enable = (next: boolean): void => {
    const patch: Partial<RemoteConfig> = { enabled: next }
    // 第一次开启就顺手选上一条可用通道，避免出现「开了但手机连不上」
    if (next && status?.config.tunnel === 'off') {
      if (status.config.fixedUrl && status.config.tunnelToken) patch.tunnel = 'named'
      else if (status.config.ngrokDomain && status.config.ngrokToken) patch.tunnel = 'ngrok'
      else if (!status.config.customUrl) patch.tunnel = 'cloudflared'
    }
    void run(() => window.piStudio.remote.update(patch), next ? '手机接入已开启' : '手机接入已关闭')
  }

  const savePort = (): void => {
    const value = Number(port)
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
      toast('error', '端口需在 1024–65535 之间')
      return
    }
    void run(() => window.piStudio.remote.update({ port: value }), '端口已更新')
  }

  const download = async (): Promise<void> => {
    setDownloading(true)
    setDownloadError('')
    try {
      const result = await window.piStudio.remote.downloadCloudflared()
      if (!result.ok) {
        setDownloadError(result.error || '下载失败')
        toast('error', result.error || '下载失败')
        return
      }
      toast('success', `cloudflared 已就绪（${result.source ?? '下载完成'}），正在重启隧道`)
      setStatus(await window.piStudio.remote.status())
    } catch (error) {
      // IPC 本身失败（例如主进程还是旧版本）时也要留下可见提示
      const message = error instanceof Error ? error.message : String(error)
      setDownloadError(`下载没能开始：${message}`)
      toast('error', `下载没能开始：${message}`)
    } finally {
      setDownloading(false)
      setProgress(null)
    }
  }

  const pickBinary = async (): Promise<void> => {
    const path = await window.piStudio.remote.pickCloudflared()
    if (path) void run(() => window.piStudio.remote.update({ cloudflaredPath: path }), '已使用指定文件')
  }

  const saveNamed = (): void => {
    const url = fixedUrl.trim().replace(/\/+$/u, '')
    const token = tunnelToken.trim()
    if (!/^https:\/\/[^\s]+$/u.test(url)) {
      toast('error', '固定地址需要填 https:// 开头的域名')
      return
    }
    if (!token) {
      toast('error', '请填写 Cloudflare 隧道 token')
      return
    }
    setFixedUrl(url)
    void run(
      () => window.piStudio.remote.update({ fixedUrl: url, tunnelToken: token }),
      '固定隧道已保存，正在连接'
    )
  }

  const saveNgrok = (): void => {
    const domain = ngrokDomain.trim().replace(/^https?:\/\//iu, '').replace(/\/+$/u, '')
    const token = ngrokToken.trim()
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/iu.test(domain)) {
      toast('error', '请填写 ngrok 给的域名，例如 xxx-yyy.ngrok-free.app')
      return
    }
    if (!token) {
      toast('error', '请填写 ngrok authtoken')
      return
    }
    setNgrokDomain(domain)
    void run(
      () => window.piStudio.remote.update({ ngrokDomain: domain, ngrokToken: token }),
      'ngrok 已保存，正在连接'
    )
  }

  const installNgrok = async (): Promise<void> => {
    setDownloading(true)
    setDownloadError('')
    try {
      const result = await window.piStudio.remote.downloadNgrok()
      if (!result.ok) {
        setDownloadError(result.error || '下载失败')
        toast('error', result.error || '下载失败')
        return
      }
      toast('success', 'ngrok 已就绪，正在重启隧道')
      setStatus(await window.piStudio.remote.status())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setDownloadError(`下载没能开始：${message}`)
      toast('error', `下载没能开始：${message}`)
    } finally {
      setDownloading(false)
      setProgress(null)
    }
  }

  const chooseNgrok = async (): Promise<void> => {
    const path = await window.piStudio.remote.pickNgrok()
    if (path) void run(() => window.piStudio.remote.update({ ngrokPath: path }), '已使用指定文件')
  }

  const copy = (text: string): void => {
    void window.piStudio.clipboard.write(text)
    toast('success', '已复制')
  }

  const saveSakura = async (): Promise<void> => {
    const token = sakuraToken.trim()
    // 密钥有 16 位和 32 位两种（重置后会变 32 位），长度对不上直接提示，对错交给服务端
    if (!/^(?:[0-9a-z]{16}|[0-9a-z]{32})$/iu.test(token)) {
      toast('error', '访问密钥是 16 或 32 位字母数字，请到面板「用户信息 → 账号信息」重新复制')
      return
    }
    const url = sakuraUrl.trim().replace(/\/+$/u, '')
    await run(
      () => window.piStudio.remote.update({ sakuraToken: token, sakuraUrl: url }),
      '访问密钥已保存，正在连接'
    )
    setSakuraBusy(true)
    try {
      const panel = await window.piStudio.remote.sakuraStatus(true)
      setSakuraPanel(panel)
      if (panel.error) toast('error', panel.error)
      else if (panel.account) toast('success', `已连接 ${panel.account.name || '樱花账号'}`)
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSakuraBusy(false)
    }
  }

  const chooseSakuraTunnel = (id: string): void => {
    const hit = sakuraPanel?.tunnels.find((item) => String(item.id) === id)
    void run(
      () =>
        window.piStudio.remote.update({
          sakuraTunnelId: id,
          ...(hit?.url && !sakuraUrl.trim() ? { sakuraUrl: hit.url } : {})
        }),
      id ? '隧道已选择，正在启动' : '已停止托管隧道'
    )
  }

  const downloadSakuraFrpc = async (): Promise<void> => {
    setSakuraBusy(true)
    setDownloadError('')
    try {
      const result = await window.piStudio.remote.downloadFrpc()
      if (!result.ok) {
        setDownloadError(result.error || '下载失败')
        toast('error', result.error || '下载失败')
        return
      }
      toast('success', `frpc ${result.version ?? ''} 已就绪`)
      setSakuraPanel(await window.piStudio.remote.sakuraStatus(false))
      setStatus(await window.piStudio.remote.status())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setDownloadError(message)
      toast('error', message)
    } finally {
      setSakuraBusy(false)
    }
  }

  const chooseFrpc = async (): Promise<void> => {
    const path = await window.piStudio.remote.pickFrpc()
    if (path) void run(() => window.piStudio.remote.update({ sakuraFrpcPath: path }), '已使用指定文件')
  }

  const openSakuraLogin = (): void => {
    void window.piStudio.remote.openSakuraLogin()
    toast('info', '在弹出的窗口里登录一次，之后一直有效')
  }

  const runSakuraCheckin = async (): Promise<void> => {
    setSakuraBusy(true)
    try {
      const panel = await window.piStudio.remote.sakuraCheckin()
      setSakuraPanel(panel)
      if (panel.sign.state === 'done') toast('success', panel.sign.message)
      else if (panel.sign.state === 'running') toast('info', '已开始签到，按窗口里的提示完成验证码即可')
      else if (panel.sign.state === 'waiting') toast('info', panel.sign.message)
      else if (panel.sign.state === 'error') toast('error', panel.sign.message)
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSakuraBusy(false)
    }
  }

  const saveSignin = (enabled: boolean, at: string): void => {
    setSigninAt(at)
    void run(
      () => window.piStudio.remote.update({ sakuraSignin: enabled, sakuraSigninAt: at }),
      enabled ? `每天 ${at} 自动签到` : '已关闭自动签到'
    )
  }

  if (!status) {
    return (
      <>
        <h1 className="set-h1">手机接入</h1>
        <p className="set-desc">正在读取状态…</p>
      </>
    )
  }

  const config = status.config
  const on = config.enabled
  const selectedTunnel = sakuraPanel?.tunnels.find((item) => String(item.id) === config.sakuraTunnelId)
  const stateText =
    status.tunnelState === 'online'
      ? '已就绪'
      : status.tunnelState === 'starting'
        ? '正在建立'
        : status.tunnelState === 'error'
          ? '未连接'
          : '未启用'
  const stateClass =
    status.tunnelState === 'online'
      ? 'chip chip-done'
      : status.tunnelState === 'starting'
        ? 'chip chip-wait'
        : status.tunnelState === 'error'
          ? 'chip chip-red'
          : 'chip'

  return (
    <>
      <h1 className="set-h1">手机接入</h1>
      <p className="set-desc">
        手机只做遥控器：打开历史会话、新建对话、发消息、中断生成、审批扩展请求。真正的 pi 与工具仍然只在你的电脑上运行。
      </p>

      <div className="set-card">
        <div className="set-row">
          <div className="label">
            <div className="t">
              <Smartphone size={12} /> 允许手机连接
            </div>
            <div className="d">
              开启后在本机 127.0.0.1 上启动一个专用服务，只有通过配对码授权的设备能访问。
            </div>
          </div>
          <div className="control">
            <span className={on ? 'chip chip-done' : 'chip'}>{on ? '运行中' : '已关闭'}</span>
            <button className={cn('switch', on && 'on')} disabled={busy} onClick={() => enable(!on)} aria-label="启用手机接入" />
          </div>
        </div>

        {on && (
          <>
            <div className="set-row">
              <div className="label">
                <div className="t">
                  <Wifi size={12} /> 同一 WiFi 直连
                </div>
                <div className="d">
                  开启后服务监听 0.0.0.0，手机在同一个网络里直接用下面的地址，不需要任何隧道、不花钱；配对码照旧校验。
                </div>
                {config.listenLan && status.lanUrls.length > 0 && (
                  <div
                    className="d mono"
                    style={{ fontSize: 10.5, wordBreak: 'break-all', cursor: 'pointer' }}
                    onClick={() => copy(status.lanUrls[0])}
                  >
                    {status.lanUrls.join('   ·   ')}
                  </div>
                )}
                {config.listenLan && on && status.lanUrls.length === 0 && (
                  <div className="d" style={{ color: 'var(--amber)' }}>
                    没有检测到局域网地址，可能电脑没连 WiFi 或只有虚拟网卡。
                  </div>
                )}
              </div>
              <div className="control">
                <button
                  className={cn('switch', config.listenLan && 'on')}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => window.piStudio.remote.update({ listenLan: !config.listenLan }),
                      config.listenLan ? '已关闭局域网访问' : '已开启局域网访问'
                    )
                  }
                  aria-label="局域网访问"
                />
              </div>
            </div>

            <div className="set-row">
              <div className="label">
                <div className="t">
                  <ShieldCheck size={12} /> 手机能做什么
                </div>
                <div className="d">
                  管理面（改会话名、删会话、切模型与思考等级、开关技能、改设置）默认开放；文件（翻目录、读写文件、上传下载）与终端（在电脑上敲任意命令）
                  属于把机器交出去的能力，默认关闭，只能在电脑上逐项打开 —— 手机端无法给自己提权。
                </div>
              </div>
              <div className="control" style={{ flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                <label className="set-toggle-inline">
                  <span>管理面</span>
                  <button
                    className={cn('switch', config.permissions?.manage && 'on')}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () =>
                          window.piStudio.remote.update({
                            permissions: {
                              manage: !config.permissions?.manage,
                              files: !!config.permissions?.files,
                              terminal: !!config.permissions?.terminal
                            }
                          }),
                        config.permissions?.manage ? '已关闭手机管理权限' : '已开启手机管理权限'
                      )
                    }
                    aria-label="手机管理权限"
                  />
                </label>
                <label className="set-toggle-inline">
                  <span>文件</span>
                  <button
                    className={cn('switch', config.permissions?.files && 'on')}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () =>
                          window.piStudio.remote.update({
                            permissions: {
                              manage: !!config.permissions?.manage,
                              files: !config.permissions?.files,
                              terminal: !!config.permissions?.terminal
                            }
                          }),
                        config.permissions?.files ? '已关闭手机文件权限' : '已开启手机文件权限'
                      )
                    }
                    aria-label="手机文件权限"
                  />
                </label>
                <label className="set-toggle-inline">
                  <span>终端</span>
                  <button
                    className={cn('switch', config.permissions?.terminal && 'on')}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () =>
                          window.piStudio.remote.update({
                            permissions: {
                              manage: !!config.permissions?.manage,
                              files: !!config.permissions?.files,
                              terminal: !config.permissions?.terminal
                            }
                          }),
                        config.permissions?.terminal ? '已关闭手机终端权限' : '已开启手机终端权限'
                      )
                    }
                    aria-label="手机终端权限"
                  />
                </label>
              </div>
            </div>

            <div className="set-row">
              <div className="label">
                <div className="t">
                  <Link2 size={12} /> 公网通道
                </div>
                <div className="d">
                  本机监听 {config.listenLan ? '0.0.0.0' : '127.0.0.1'}:{status.port}
                  ，需要一条出站通道才能让不在同一网络的手机访问。推荐樱花 frp：地址固定、不缓冲流式输出。
                </div>
              </div>
              <div className="control">
                <select
                  className="field set-select"
                  value={config.tunnel}
                  disabled={busy}
                  onChange={(event) =>
                    void run(
                      () => window.piStudio.remote.update({ tunnel: event.target.value as RemoteConfig['tunnel'] }),
                      '公网通道已切换'
                    )
                  }
                >
                  <option value="sakura">樱花 frp（推荐，地址固定）</option>
                  <option value="cloudflared">Cloudflare 快速隧道（地址每次变）</option>
                  <option value="named">Cloudflare 固定隧道（自己的域名）</option>
                  <option value="ngrok">ngrok 免费固定域名（不用买域名）</option>
                  <option value="custom">手动地址（自建 frp / Tailscale）</option>
                  <option value="off">不暴露（仅本机调试）</option>
                </select>
                <span className={stateClass}>{stateText}</span>
              </div>
            </div>

            {config.tunnel === 'named' && (
              <>
                <div className="set-row">
                  <div className="label">
                    <div className="t">固定对外地址</div>
                    <div className="d">
                      在 Cloudflare 里给这条隧道配的域名，重启电脑或隧道都不会变，App 记住一次就能一直用。
                    </div>
                  </div>
                  <div className="control">
                    <input
                      className="field"
                      style={{ width: 240 }}
                      placeholder="https://pi.example.com"
                      value={fixedUrl}
                      spellCheck={false}
                      onChange={(event) => setFixedUrl(event.target.value)}
                    />
                  </div>
                </div>
                <div className="set-row">
                  <div className="label">
                    <div className="t">隧道 token</div>
                    <div className="d">
                      在 Zero Trust → Networks → Tunnels 里创建 cloudflared 隧道后复制。token
                      等同于这条隧道的钥匙，只保存在本机设置里，不要发给别人。
                    </div>
                  </div>
                  <div className="control">
                    <input
                      className="field"
                      style={{ width: 240 }}
                      type="password"
                      placeholder="eyJhIjoi…"
                      value={tunnelToken}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) => setTunnelToken(event.target.value)}
                    />
                    <button className="btn outline sm" disabled={busy} onClick={saveNamed}>
                      保存并连接
                    </button>
                  </div>
                </div>
                <div className="set-row">
                  <div className="label">
                    <div className="t">怎么拿到这两项</div>
                    <div className="d">
                      1. 把域名托管到 Cloudflare（免费套餐即可）。<br />
                      2. Zero Trust → Networks → Tunnels → Create a tunnel，类型选 Cloudflared，复制 token。<br />
                      3. 在该隧道的 Public Hostname 里加一条：域名填好，Service 选 HTTP，URL 填{' '}
                      <span className="mono">127.0.0.1:{status.port}</span>。<br />
                      4. 把域名与 token 填到上面点保存，状态变成「已就绪」后扫码即可。
                    </div>
                  </div>
                  <div className="control">
                    <button
                      className="btn outline sm"
                      onClick={() => void window.piStudio.app.openExternal('https://one.dash.cloudflare.com/')}
                    >
                      <ExternalLink size={12} /> 打开 Cloudflare
                    </button>
                    <button className="btn ghost sm" onClick={() => copy(`127.0.0.1:${status.port}`)}>
                      <Copy size={12} /> 复制回源地址
                    </button>
                  </div>
                </div>
              </>
            )}

            {config.tunnel === 'ngrok' && (
              <>
                <div className="set-row">
                  <div className="label">
                    <div className="t">ngrok 固定域名</div>
                    <div className="d">
                      免费账号自带一个固定子域名（Dashboard → Universal Gateway → Domains），填进来后每次重启都是这个地址。
                    </div>
                  </div>
                  <div className="control">
                    <input
                      className="field"
                      style={{ width: 240 }}
                      placeholder="xxx-yyy.ngrok-free.app"
                      value={ngrokDomain}
                      spellCheck={false}
                      onChange={(event) => setNgrokDomain(event.target.value)}
                    />
                  </div>
                </div>
                <div className="set-row">
                  <div className="label">
                    <div className="t">authtoken</div>
                    <div className="d">
                      在 Dashboard → Getting Started → Your Authtoken 复制。token 走环境变量传给
                      ngrok，不会出现在进程命令行里。
                    </div>
                  </div>
                  <div className="control">
                    <input
                      className="field"
                      style={{ width: 240 }}
                      type="password"
                      placeholder="2abc…"
                      value={ngrokToken}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) => setNgrokToken(event.target.value)}
                    />
                    <button className="btn outline sm" disabled={busy} onClick={saveNgrok}>
                      保存并连接
                    </button>
                  </div>
                </div>
                <div className="set-row">
                  <div className="label">
                    <div className="t">怎么拿到这两项</div>
                    <div className="d">
                      1. 用 GitHub 或邮箱注册 ngrok（免费，不需要买域名）。<br />
                      2. Domains 页面领取一个 <span className="mono">*.ngrok-free.app</span>（免费账号 1 个）。<br />
                      3. 复制 Your Authtoken，和域名一起填到上面点保存。<br />
                      4. 状态变成「已就绪」后扫码；域名重启也不变。<br />
                      免费版第一次打开会先看到 ngrok 的提示页，点一次「Visit Site」之后就不再出现。
                    </div>
                  </div>
                  <div className="control">
                    <button
                      className="btn outline sm"
                      onClick={() => void window.piStudio.app.openExternal('https://dashboard.ngrok.com/get-started/your-authtoken')}
                    >
                      <ExternalLink size={12} /> 打开 ngrok
                    </button>
                  </div>
                </div>
                <div className="set-row">
                  <div className="label">
                    <div className="t">ngrok</div>
                    <div className="d mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>
                      {config.ngrokPath || '自动查找 PATH 或应用数据目录'}
                    </div>
                    <div className="d">
                      未安装时点「下载」，从官方 CDN 取 zip 并解压到应用数据目录；也可以自己下载后点「选择文件」。
                    </div>
                    {status.tunnelDetail && (
                      <div className="d" style={{ color: status.tunnelState === 'error' ? 'var(--red)' : undefined }}>
                        {status.tunnelDetail}
                      </div>
                    )}
                    {downloadError && (
                      <div className="d" style={{ color: 'var(--red)' }}>
                        {downloadError}
                      </div>
                    )}
                  </div>
                  <div className="control">
                    <button className="btn outline sm" disabled={downloading} onClick={() => void installNgrok()}>
                      <Download size={12} /> {downloading ? '下载中…' : '下载'}
                    </button>
                    <button className="btn ghost sm" disabled={busy} onClick={() => void chooseNgrok()}>
                      选择文件
                    </button>
                    <button
                      className="btn ghost sm"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await window.piStudio.remote.stop()
                          return window.piStudio.remote.start()
                        }, '隧道已重启')
                      }
                    >
                      <RefreshCw size={12} /> 重试
                    </button>
                  </div>
                </div>
                {progress && (
                  <div className="remote-dl">
                    <div className="remote-dl-track">
                      <i
                        className={progress.total > 0 ? '' : 'indeterminate'}
                        style={{
                          width: progress.total > 0 ? `${Math.min(100, (progress.received / progress.total) * 100)}%` : undefined
                        }}
                      />
                    </div>
                    <div className="remote-dl-text">
                      {progress.source ? `来自 ${progress.source}` : '正在准备下载…'}
                      {progress.received > 0 && ` · ${fmtSize(progress.received)}`}
                      {progress.total > 0 && ` / ${fmtSize(progress.total)}`}
                      {progress.speed > 0 && ` · ${fmtSize(progress.speed)}/s`}
                    </div>
                  </div>
                )}
              </>
            )}

            {(config.tunnel === 'cloudflared' || config.tunnel === 'named') && (
              <>
              <div className="set-row">
                <div className="label">
                  <div className="t">cloudflared</div>
                  <div className="d mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>
                    {config.cloudflaredPath || '自动查找 PATH 或应用数据目录'}
                  </div>
                  <div className="d">
                    GitHub 在国内常常只有几 KB/s，下载时会同时测速几个公共镜像并自动用最快的那个；也可以自行下载后点「选择文件」指向它。
                  </div>
                  {status.tunnelDetail && (
                    <div className="d" style={{ color: status.tunnelState === 'error' ? 'var(--red)' : undefined }}>
                      {status.tunnelDetail}
                    </div>
                  )}
                  {downloadError && (
                    <div className="d" style={{ color: 'var(--red)' }}>
                      {downloadError}
                    </div>
                  )}
                </div>
                <div className="control">
                  <button className="btn outline sm" disabled={downloading} onClick={() => void download()}>
                    <Download size={12} /> {downloading ? '下载中…' : '下载'}
                  </button>
                  <button className="btn ghost sm" disabled={busy} onClick={() => void pickBinary()}>
                    选择文件
                  </button>
                  <button
                    className="btn ghost sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await window.piStudio.remote.stop()
                        return window.piStudio.remote.start()
                      }, '隧道已重启')
                    }
                  >
                    <RefreshCw size={12} /> 重试
                  </button>
                </div>
              </div>
              {progress && (
                <div className="remote-dl">
                  <div className="remote-dl-track">
                    <i
                      className={progress.total > 0 ? '' : 'indeterminate'}
                      style={{ width: progress.total > 0 ? `${Math.min(100, (progress.received / progress.total) * 100)}%` : undefined }}
                    />
                  </div>
                  <div className="remote-dl-text">
                    {progress.source ? `来自 ${progress.source}` : '正在测速，挑选最快的下载源…'}
                    {progress.received > 0 && ` · ${fmtSize(progress.received)}`}
                    {progress.total > 0 && ` / ${fmtSize(progress.total)}`}
                    {progress.speed > 0 && ` · ${fmtSize(progress.speed)}/s`}
                  </div>
                </div>
              )}
              </>
            )}

            {config.tunnel === 'sakura' && (
              <>
                <div className="set-row">
                  <div className="label">
                    <div className="t">访问密钥</div>
                    <div className="d">
                      面板「用户信息 → 账号信息」里的访问密钥，16 位或 32 位小写字母数字。frpc
                      用它直接拉取隧道配置，不需要账号密码，也不用装 SakuraLauncher；密钥可以随时在面板重置。
                    </div>
                    {sakuraPanel?.error && (
                      <div className="d" style={{ color: 'var(--red)' }}>
                        {sakuraPanel.error}
                      </div>
                    )}
                  </div>
                  <div className="control">
                    <input
                      className="field"
                      style={{ width: 240 }}
                      type="password"
                      placeholder="访问密钥（16 / 32 位）"
                      value={sakuraToken}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) => setSakuraToken(event.target.value)}
                    />
                    <button className="btn outline sm" disabled={busy || sakuraBusy} onClick={() => void saveSakura()}>
                      {sakuraBusy ? '连接中…' : '保存并连接'}
                    </button>
                  </div>
                </div>

                <div className="set-row">
                  <div className="label">
                    <div className="t">托管隧道</div>
                    <div className="d">
                      选一条交给 Pi Studio 常驻管理，之后不用再打开樱花客户端。列表来自你的樱花面板，隧道地址会自动带出来。
                      如果樱花客户端还开着，请先退出，同一条隧道重复连接会互相挤掉。
                    </div>
                    {sakuraPanel?.account && (
                      <div className="d" style={{ fontSize: 10.5 }}>
                        {sakuraPanel.account.name || '已登录'} · {sakuraPanel.account.group || '用户组'} · 剩余{' '}
                        {fmtSize(sakuraPanel.account.trafficLeft)} · 今日已用 {fmtSize(sakuraPanel.account.trafficUsed)}
                      </div>
                    )}
                    {status.tunnelDetail && (
                      <div className="d" style={{ color: status.tunnelState === 'error' ? 'var(--red)' : undefined }}>
                        {status.tunnelDetail}
                      </div>
                    )}
                    {selectedTunnel && selectedTunnel.localPort !== status.port && (
                      <div className="d" style={{ color: 'var(--amber)' }}>
                        这条隧道的本地端口是 {selectedTunnel.localPort}，Pi Studio 现在监听 {status.port}。
                        请到樱花面板把本地端口改成 {status.port}，或者把下面的「本地端口」改成 {selectedTunnel.localPort}。
                      </div>
                    )}
                  </div>
                  <div className="control">
                    <select
                      className="field set-select"
                      style={{ width: 200 }}
                      value={config.sakuraTunnelId}
                      disabled={busy || sakuraBusy}
                      onChange={(event) => chooseSakuraTunnel(event.target.value)}
                    >
                      <option value="">不托管</option>
                      {(sakuraPanel?.tunnels ?? []).map((item) => (
                        <option key={item.id} value={String(item.id)}>
                          {item.name} · {item.type.toUpperCase()} · {item.remote || item.id}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn ghost sm"
                      onClick={() => void window.piStudio.app.openExternal('https://www.natfrp.com/user/')}
                    >
                      <ExternalLink size={12} /> 面板
                    </button>
                  </div>
                </div>

                <div className="set-row">
                  <div className="label">
                    <div className="t">对外地址</div>
                    <div className="d">
                      按节点域名 + 远程端口自动推导，也可以改成自己的子域绑定地址。国内节点只转发
                      TLS，所以必须是 <span className="mono">https://</span>；隧道编辑页把「自动 HTTPS」设为「自动」并重启隧道后才会生效。
                    </div>
                  </div>
                  <div className="control">
                    <input
                      className="field"
                      style={{ width: 240 }}
                      placeholder="https://xxx.natfrp.cloud:端口"
                      value={sakuraUrl}
                      spellCheck={false}
                      onChange={(event) => setSakuraUrl(event.target.value)}
                    />
                    <button className="btn ghost sm" onClick={() => copy(sakuraUrl)}>
                      <Copy size={12} /> 复制
                    </button>
                  </div>
                </div>

                <div className="set-row">
                  <div className="label">
                    <div className="t">frpc</div>
                    <div className="d mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>
                      {sakuraPanel?.frpcPath || config.sakuraFrpcPath || '自动查找 PATH 或应用数据目录'}
                    </div>
                    <div className="d">
                      内置樱花定制的 frpc，下载后校验 MD5 与版本号，直接由主进程托管运行；也可以指定已有的 frpc。
                    </div>
                    {downloadError && (
                      <div className="d" style={{ color: 'var(--red)' }}>
                        {downloadError}
                      </div>
                    )}
                  </div>
                  <div className="control">
                    <button className="btn outline sm" disabled={sakuraBusy} onClick={() => void downloadSakuraFrpc()}>
                      <Download size={12} /> {sakuraBusy ? '下载中…' : '下载 frpc'}
                    </button>
                    <button className="btn ghost sm" disabled={busy} onClick={() => void chooseFrpc()}>
                      选择文件
                    </button>
                    <button
                      className="btn ghost sm"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await window.piStudio.remote.stop()
                          return window.piStudio.remote.start()
                        }, '隧道已重启')
                      }
                    >
                      <RefreshCw size={12} /> 重试
                    </button>
                  </div>
                </div>

                {progress && (
                  <div className="remote-dl">
                    <div className="remote-dl-track">
                      <i
                        className={progress.total > 0 ? '' : 'indeterminate'}
                        style={{
                          width:
                            progress.total > 0 ? `${Math.min(100, (progress.received / progress.total) * 100)}%` : undefined
                        }}
                      />
                    </div>
                    <div className="remote-dl-text">
                      {progress.source ? `来自 ${progress.source}` : '正在准备下载…'}
                      {progress.received > 0 && ` · ${fmtSize(progress.received)}`}
                      {progress.total > 0 && ` / ${fmtSize(progress.total)}`}
                      {progress.speed > 0 && ` · ${fmtSize(progress.speed)}/s`}
                    </div>
                  </div>
                )}
              </>
            )}

            {config.tunnel === 'custom' && (
              <div className="set-row">
                <div className="label">
                  <div className="t">对外地址</div>
                  <div className="d">
                    用樱花 frp、自建 frp、Tailscale 或反向代理把 127.0.0.1:{status.port} 暴露出去，把拿到的地址填这里。
                    樱花 frp 请建 TCP 隧道（本地端口填 {status.port}），并把隧道里的「自动 HTTPS」选成
                    自动 —— 国内节点会拦截明文 HTTP，只用 http:// 访问会看到 Sakura 的 501 页面。
                  </div>
                </div>
                <div className="control">
                  <input
                    className="field"
                    style={{ width: 240 }}
                    placeholder="https://pi.example.com"
                    value={customUrl}
                    spellCheck={false}
                    onChange={(event) => setCustomUrl(event.target.value)}
                  />
                  <button
                    className="btn outline sm"
                    disabled={busy}
                    onClick={() => {
                      const raw = customUrl.trim()
                      if (!raw) {
                        toast('error', '请填写隧道地址')
                        return
                      }
                      let url = raw
                      if (!/^https?:\/\//u.test(url)) {
                        // 内网地址默认 http，公网域名默认 https：国内 frp 会拦截明文 HTTP
                        const host = url.split('/')[0].replace(/:\d+$/u, '')
                        const local =
                          host === 'localhost' ||
                          /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/u.test(
                            host
                          )
                        url = `${local ? 'http' : 'https'}://${url}`
                      }
                      setCustomUrl(url)
                      void run(() => window.piStudio.remote.update({ customUrl: url }), '地址已保存')
                    }}
                  >
                    保存
                  </button>
                </div>
              </div>
            )}

            <div className="set-row">
              <div className="label">
                <div className="t">本地端口</div>
                <div className="d">修改端口会重启服务，已连接的手机需要重新连接。</div>
              </div>
              <div className="control">
                <input
                  className="field"
                  style={{ width: 90 }}
                  value={port}
                  inputMode="numeric"
                  onChange={(event) => setPort(event.target.value.replace(/\D/gu, ''))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') savePort()
                  }}
                />
                <button className="btn ghost sm" disabled={busy} onClick={savePort}>
                  应用
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      <div className="set-card">
        <div className="set-card-head">
          <CalendarCheck size={12} /> 樱花每日签到
        </div>
        <div className="set-card-body">
          <div className="set-row">
            <div className="label">
              <div className="t">自动签到</div>
              <div className="d">
                到点先用访问密钥查一次状态，今天已经签过就静默跳过、不弹窗；验证码会由本机模型识别并自动点选，认不出时才把窗口闪到最前并发系统通知，按提示点几下就完成。
              </div>
              <div className="d">
                {config.sakuraSignin
                  ? `已开启，每天 ${signinAt} 左右执行（0–3 分钟随机延迟）`
                  : '未开启，只会手动签到'}
                {sakuraPanel?.sign.message && ` · ${sakuraPanel.sign.message}`}
              </div>
              {config.sakuraSigninLast > 0 && (
                <div className="d" style={{ fontSize: 10.5 }}>
                  上次成功：{new Date(config.sakuraSigninLast).toLocaleString('zh-CN')}
                  {sakuraPanel?.sign.days ? ` · 连续 ${sakuraPanel.sign.days} 天` : ''}
                </div>
              )}
              {(sakuraPanel?.sign.lastTryAt ?? 0) > 0 || (sakuraPanel?.sign.nextRunAt ?? 0) > 0 ? (
                <div className="d" style={{ fontSize: 10.5 }}>
                  {sakuraPanel?.sign.lastTryAt
                    ? `上次尝试：${new Date(sakuraPanel.sign.lastTryAt).toLocaleString('zh-CN')}`
                    : ''}
                  {sakuraPanel?.sign.nextRunAt
                    ? `${sakuraPanel.sign.lastTryAt ? ' · ' : ''}下次执行：${new Date(
                        sakuraPanel.sign.nextRunAt
                      ).toLocaleString('zh-CN')}`
                    : ''}
                </div>
              ) : null}
            </div>
            <div className="control">
              <input
                className="field"
                style={{ width: 110 }}
                type="time"
                value={signinAt}
                disabled={busy}
                onChange={(event) => saveSignin(config.sakuraSignin, event.target.value || '09:30')}
              />
              <button
                className={cn('switch', config.sakuraSignin && 'on')}
                disabled={busy}
                onClick={() => saveSignin(!config.sakuraSignin, signinAt)}
                aria-label="自动签到"
              />
            </div>
          </div>

          <div className="set-row">
            <div className="label">
              <div className="t">签到登录态</div>
              <div className="d">
                签到走官网的网页接口（要过 GeeTest），所以需要一个登录态：点「登录樱花」在窗口里登录一次，
                cookie 存在独立分区里长期复用，密码不保存在本机。
              </div>
              <div
                className="d"
                style={{
                  color:
                    sakuraPanel?.sign.state === 'error'
                      ? 'var(--red)'
                      : sakuraPanel?.sign.state === 'waiting'
                        ? 'var(--amber)'
                        : undefined
                }}
              >
                {sakuraPanel?.sign.state === 'running'
                  ? '正在签到…'
                  : sakuraPanel?.sign.state === 'waiting'
                    ? sakuraPanel.sign.message
                    : sakuraPanel?.sign.signedToday
                      ? `今天已签到${sakuraPanel.sign.days ? `，连续 ${sakuraPanel.sign.days} 天` : ''}`
                      : sakuraPanel?.sign.message || '尚未签到'}
              </div>
            </div>
            <div className="control">
              <button className="btn ghost sm" onClick={openSakuraLogin}>
                <ExternalLink size={12} /> 登录樱花
              </button>
              <button className="btn outline sm" disabled={sakuraBusy} onClick={() => void runSakuraCheckin()}>
                {sakuraBusy ? '处理中…' : '立即签到'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {on && (
        <div className="set-card">
          <div className="set-card-head">
            <QrCode size={12} /> 扫码配对
          </div>
          <div className="set-card-body">
            {status.qr ? (
              <div className="remote-pair">
                <img className="remote-qr" src={status.qr} alt="手机配对二维码" />
                <div className="remote-pair-info">
                  <div className="remote-code">{status.pairingCode}</div>
                  <div className="remote-hint">
                    配对码 10 分钟内有效，配对成功后自动换新码。
                    <br />
                    用手机相机扫码，或手动输入这 8 位数字。
                  </div>
                  <div className="remote-url mono">{status.publicUrl}</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn outline sm" onClick={() => copy(status.publicUrl)}>
                      <Copy size={12} /> 复制地址
                    </button>
                    <button
                      className="btn ghost sm"
                      disabled={busy}
                      onClick={() => void run(() => window.piStudio.remote.rotateCode(), '已换新配对码')}
                    >
                      <RefreshCw size={12} /> 换一个
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="remote-empty">
                <QrCode size={22} />
                <div>
                  <b>还没有可用的地址</b>
                  <span>
                    公网隧道填好配置、状态变成「已就绪」后这里会出现二维码；只在家里用的话，打开上面的「同一 WiFi 直连」就会有局域网地址，不用等隧道。
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {on && (
        <div className="set-card">
          <div className="set-card-head">
            <Smartphone size={12} /> 装成 Android App
          </div>
          <div className="set-card-body">
            <div className="remote-notes" style={{ marginTop: 0 }}>
              <div>
                手机浏览器打开上面的地址，页面里点「下载 Android 安装包」即可安装。3.0 起是
                Kotlin + Compose 的原生界面，底部三屏「对话 / 文件 / 我的」，手机上不放开命令行。
              </div>
              <div>
                首次打开 App 时点「从相册识别二维码」，选一张这块二维码的照片（或截图传过去），地址与配对码会自动填好。
                配对凭据存在 App 本地，地址不变就一直有效；覆盖安装升级不用重新配对。
              </div>
              <div>
                隧道地址照电脑上显示的原样填。免费隧道节点常常多个用户共用一张证书、与地址域名对不上，
                App 会把证书摆出来让你「确认并记住这一张」（等价浏览器的「继续访问」），只记这一张，证书换了会再问。
                推荐樱花 frp：地址固定、重启不变；Cloudflare 快速隧道每次重启都换域名，只适合临时连接。
              </div>
            </div>

            <div className="remote-device">
              <div className="remote-device-main">
                <div className="n">手机安装包 · {apk?.current ? apk.current.versionName : '未打包'}</div>
                <div className="d mono">
                  {apk?.current
                    ? `code ${apk.current.versionCode} · ${
                        apk.current.source === 'downloaded' ? '电脑上下载的，可单独更新' : '安装包里那份'
                      } · ${new Date(apk.current.builtAt).toLocaleString('zh-CN', {
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}`
                    : '在电脑上跑 npm run android，或点下面的检查更新从 Release 拉一份'}
                  {apk?.latest ? ` · Release 最新 ${apk.latest.versionName}` : ''}
                </div>
                {apk?.error ? <div className="d">{apk.error}</div> : null}
              </div>
              <button className="btn ghost sm" disabled={apkBusy} onClick={() => void checkApk()}>
                <RefreshCw size={12} /> 检查更新
              </button>
              {apk?.hasUpdate ? (
                <button className="btn sm" disabled={apkBusy} onClick={() => void updateApk()}>
                  <Download size={12} /> 更新到 {apk.latest?.versionName}
                </button>
              ) : null}
              {apk?.current?.source === 'downloaded' ? (
                <button className="btn ghost sm" disabled={apkBusy} onClick={() => void resetApk()}>
                  改用内置版
                </button>
              ) : null}
            </div>
            <div className="remote-url mono">
              手机安装包与桌面端分开更新：这里更新完，手机上「我的 → 检查更新」就能装新版，不用重装桌面端。
            </div>
          </div>
        </div>
      )}

      <div className="set-card">
        <div className="set-card-head">
          <ShieldCheck size={12} /> 已配对设备 · {status.devices.length}
        </div>
        <div className="set-card-body">
          {status.devices.length === 0 ? (
            <p style={{ margin: 0, color: 'var(--text-faint)', fontSize: 12 }}>还没有设备配对。</p>
          ) : (
            <div className="remote-devices">
              {status.devices.map((device) => (
                <div className="remote-device" key={device.id}>
                  <div className="remote-device-main">
                    <div className="n">{device.name}</div>
                    <div className="d mono">
                      最近活跃 {new Date(device.lastSeenAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                  <button
                    className="btn ghost sm"
                    disabled={busy}
                    onClick={() => void run(() => window.piStudio.remote.revoke(device.id), '已移除该设备')}
                  >
                    <Trash2 size={12} /> 移除
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="remote-notes">
            <div>手机上可以打开历史会话、新建对话、发消息、中断、审批扩展请求；不能读写文件、执行命令或改设置。</div>
            <div>设备 token 只保存哈希；移除后该设备的下一次请求立即失效。</div>
            <div>公网地址等同于入口，不要转发给他人；不用时请关闭开关。</div>
          </div>
          {status.devices.length > 0 && (
            <button
              className="btn ghost sm"
              style={{ marginTop: 10, color: 'var(--red)' }}
              disabled={busy}
              onClick={() => void run(() => window.piStudio.remote.revokeAll(), '已移除全部设备')}
            >
              断开全部设备
            </button>
          )}
        </div>
      </div>
    </>
  )
}

export function SettingsPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const updateSettings = useApp((s) => s.updateSettings)
  const toggleTheme = useApp((s) => s.toggleTheme)
  const bootstrap = useApp((s) => s.bootstrap)
  const piInfo = useApp((s) => s.piInfo)
  const refreshAll = useApp((s) => s.refreshAll)
  const setShortcutsOpen = useApp((s) => s.setShortcutsOpen)
  const toast = useApp((s) => s.toast)
  const [section, setSection] = useState<Section>('appearance')
  const [query, setQuery] = useState('')
  const [piCommand, setPiCommand] = useState(settings.piCommand)

  useEffect(() => {
    setPiCommand(settings.piCommand)
  }, [settings.piCommand])

  const nav = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return NAV
    return NAV.filter((item) => item.label.toLowerCase().includes(q))
  }, [query])

  return (
    <div className="page-scroll">
      <div className="page-container wide">
        <div className="settings-layout">
          <aside>
            <label className="search-wide settings-search">
              <Search size={12} style={{ color: 'var(--text-faint)' }} />
              <input value={query} placeholder="搜索设置" onChange={(event) => setQuery(event.target.value)} />
            </label>
            <div className="settings-nav">
              {nav.map((item) => (
                <button
                  key={item.key}
                  className={cn('settings-nav-item', section === item.key && 'active')}
                  onClick={() => setSection(item.key)}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </div>
          </aside>

          <div className="settings-content">
            {section === 'appearance' && (
              <>
                <h1 className="set-h1">外观</h1>
                <p className="set-desc">主题与密度会立即生效，并同步写入本机设置文件。</p>
                <div className="set-card">
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <Monitor size={12} /> 主题
                      </div>
                      <div className="d">浅色与深色都基于同一套设计变量，跟随系统会自动切换。</div>
                    </div>
                    <div className="control">
                      <div className="seg">
                        <button className={cn(settings.theme === 'light' && 'on')} onClick={() => void updateSettings({ theme: 'light' })}>
                          <Sun size={11} /> 浅色
                        </button>
                        <button className={cn(settings.theme === 'dark' && 'on')} onClick={() => void updateSettings({ theme: 'dark' })}>
                          <Moon size={11} /> 深色
                        </button>
                        <button className={cn(settings.theme === 'system' && 'on')} onClick={() => void updateSettings({ theme: 'system' })}>
                          跟随系统
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">侧边栏</div>
                      <div className="d">隐藏左侧的项目与会话列表，给对话区更多空间（Ctrl+B 切换右侧面板）。</div>
                    </div>
                    <div className="control">
                      <button
                        className={cn('switch', !settings.sidebarCollapsed && 'on')}
                        onClick={() => void updateSettings({ sidebarCollapsed: !settings.sidebarCollapsed })}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">快速切换</div>
                      <div className="d">不想进设置页时，可以直接切换当前主题。</div>
                    </div>
                    <div className="control">
                      <button className="btn outline sm" onClick={() => void toggleTheme()}>
                        {settings.theme === 'dark' ? <Sun size={12} /> : <Moon size={12} />}
                        切到{settings.theme === 'dark' ? '浅色' : '深色'}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {section === 'conversation' && (
              <>
                <h1 className="set-h1">对话与输入</h1>
                <p className="set-desc">控制发送方式，以及会话中思考过程与工具细节的默认展示。</p>
                <div className="set-card">
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <Command size={12} /> 发送快捷键
                      </div>
                      <div className="d">Enter 直接发送适合快速对话；Ctrl+Enter 发送可以保留多行编辑习惯。</div>
                    </div>
                    <div className="control">
                      <div className="seg">
                        <button
                          className={cn(settings.sendKey === 'enter' && 'on')}
                          onClick={() => void updateSettings({ sendKey: 'enter' })}
                        >
                          Enter
                        </button>
                        <button
                          className={cn(settings.sendKey === 'ctrl-enter' && 'on')}
                          onClick={() => void updateSettings({ sendKey: 'ctrl-enter' })}
                        >
                          Ctrl+Enter
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">显示思考过程</div>
                      <div className="d">推理模型的 thinking 片段会折叠展示，展开后可看到完整推理。</div>
                    </div>
                    <div className="control">
                      <button
                        className={cn('switch', settings.showThinking && 'on')}
                        onClick={() => void updateSettings({ showThinking: !settings.showThinking })}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">默认展开工具卡片</div>
                      <div className="d">开启后，命令输出与文件 diff 会在会话里直接展开。</div>
                    </div>
                    <div className="control">
                      <button
                        className={cn('switch', settings.expandTools && 'on')}
                        onClick={() => void updateSettings({ expandTools: !settings.expandTools })}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <Keyboard size={12} /> 快捷键一览
                      </div>
                      <div className="d">查看所有键盘操作。</div>
                    </div>
                    <div className="control">
                      <button className="btn outline sm" onClick={() => setShortcutsOpen(true)}>
                        打开说明
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {section === 'runtime' && (
              <>
                <h1 className="set-h1">pi 运行时</h1>
                <p className="set-desc">Pi Studio 通过 RPC 与你本机的 pi 通信。这里只影响启动方式，不修改 pi 的配置。</p>
                <div className="set-card">
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <Terminal size={12} /> pi 命令
                      </div>
                      <div className="d">
                        默认使用 PATH 中的 pi。若使用自定义路径，填写可执行文件的完整路径（如 /usr/local/bin/pi）。
                      </div>
                    </div>
                    <div className="control">
                      <input
                        className="field"
                        value={piCommand}
                        spellCheck={false}
                        onChange={(event) => setPiCommand(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void updateSettings({ piCommand })
                        }}
                      />
                      <button className="btn outline sm" onClick={() => void updateSettings({ piCommand })}>
                        保存
                      </button>
                      <button className="btn ghost sm" onClick={() => void refreshAll()}>
                        <RefreshCw size={12} /> 检测
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <Server size={12} /> 运行时状态
                      </div>
                      <div className="d mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>
                        {piInfo?.command} · {piInfo?.version || '未检测到版本'}
                      </div>
                    </div>
                    <div className="control">
                      {piInfo?.reachable ? (
                        <span className="chip chip-done">
                          <Check size={9} /> 可用
                        </span>
                      ) : (
                        <span className="chip chip-wait">
                          <CircleAlert size={9} /> {piInfo?.error || '不可用'}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <FileCode2 size={12} /> 配置目录
                      </div>
                      <div className="d mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>
                        {piInfo?.configDir}
                      </div>
                    </div>
                    <div className="control">
                      <button className="btn ghost sm" onClick={() => void window.piStudio.app.showItemInFolder(piInfo?.configDir ?? '')}>
                        打开
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">模型的默认值</div>
                      <div className="d">模型与 provider 请到「模型配置」页面修改，会写入 pi 的 settings.json。</div>
                    </div>
                    <div className="control">
                      <button className="btn ghost sm" onClick={() => useApp.getState().navigate('models')}>
                        <Sparkles size={12} /> 前往
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {section === 'panels' && (
              <>
                <h1 className="set-h1">面板布局</h1>
                <p className="set-desc">工作台的默认展开状态。</p>
                <div className="set-card">
                  <div className="set-row">
                    <div className="label">
                      <div className="t">启动时展开右侧面板</div>
                      <div className="d">右侧面板包含上下文、文件树与工具调用记录。</div>
                    </div>
                    <div className="control">
                      <button
                        className={cn('switch', settings.rightPanelOpen && 'on')}
                        onClick={() => void updateSettings({ rightPanelOpen: !settings.rightPanelOpen })}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">显示侧边栏</div>
                      <div className="d">与外观页的开关相同。</div>
                    </div>
                    <div className="control">
                      <button
                        className={cn('switch', !settings.sidebarCollapsed && 'on')}
                        onClick={() => void updateSettings({ sidebarCollapsed: !settings.sidebarCollapsed })}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">重置设置</div>
                      <div className="d">恢复默认的主题、快捷键与面板状态（不会删除项目与会话）。</div>
                    </div>
                    <div className="control">
                      <button
                        className="btn ghost sm"
                        onClick={async () => {
                          await updateSettings({
                            theme: 'light',
                            sendKey: 'enter',
                            showThinking: true,
                            expandTools: false,
                            sidebarCollapsed: false,
                            rightPanelOpen: true,
                            closeToTray: false
                          })
                          toast('success', '已恢复默认设置')
                        }}
                      >
                        <RotateCcw size={12} /> 恢复默认
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {section === 'window' && (
              <>
                <h1 className="set-h1">窗口与托盘</h1>
                <p className="set-desc">决定点关闭按钮时是退出，还是收进系统托盘在后台继续跑。</p>
                <div className="set-card">
                  <div className="set-row">
                    <div className="label">
                      <div className="t">
                        <AppWindow size={12} /> 关闭窗口时收进托盘
                      </div>
                      <div className="d">
                        开启后 Pi Studio 留在托盘继续运行，正在跑的会话、手机接入和樱花签到都不会中断；
                        需要真正退出时右键托盘图标选「退出 Pi Studio」。默认关闭，关闭窗口即退出。
                      </div>
                    </div>
                    <div className="control">
                      <button
                        className={cn('switch', settings.closeToTray && 'on')}
                        onClick={() => void updateSettings({ closeToTray: !settings.closeToTray })}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="label">
                      <div className="t">托盘图标在哪</div>
                      <div className="d">
                        Windows 11 默认把新图标折叠到任务栏右下角的「^」里，可以拖到任务栏上常显。单击图标即可回到主界面。
                      </div>
                    </div>
                    <div className="control">
                      <span className="muted" style={{ fontSize: 12 }}>{settings.closeToTray ? '已启用' : '未启用'}</span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {section === 'remote' && <RemoteCard />}

            {section === 'about' && (
              <>
                <h1 className="set-h1">关于与许可</h1>
                <p className="set-desc">版本信息与开源许可说明。</p>
                <div className="set-card">
                  <div className="set-card-head">
                    <Info size={12} /> 版本
                  </div>
                  <div className="set-card-body">
                    <div style={{ display: 'grid', gap: 7 }}>
                      <div className="kv">
                        <span className="k">Pi Studio</span>
                        <span className="v mono">{bootstrap?.appVersion || '—'}</span>
                      </div>
                      <div className="kv">
                        <span className="k">Electron / Chromium</span>
                        <span className="v mono">
                          {bootstrap?.electronVersion} / {bootstrap?.chromeVersion}
                        </span>
                      </div>
                      <div className="kv">
                        <span className="k">Node</span>
                        <span className="v mono">{bootstrap?.nodeVersion}</span>
                      </div>
                      <div className="kv">
                        <span className="k">平台</span>
                        <span className="v mono">
                          {bootstrap?.platform} · {bootstrap?.userDataDir}
                        </span>
                      </div>
                      <div className="kv">
                        <span className="k">pi 运行时</span>
                        <span className="v mono">{piInfo?.version || '未检测到'}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="set-card">
                  <div className="set-card-head">
                    <Scale size={12} /> 许可与致谢
                  </div>
                  <div className="set-card-body">
                    <p style={{ marginTop: 0 }}>
                      Pi Studio 以 MIT 许可发布。界面布局与设计 token 参考了 MIT 许可的 OMP Studio，
                      未使用其任何图标、名称或品牌素材；图标来自 lucide-react（ISC）。
                    </p>
                    <div className="license-box">{LICENSE_TEXT}</div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      <button
                        className="btn outline sm"
                        onClick={() => void window.piStudio.app.openExternal('https://github.com/the-snowpear/omp-studio')}
                      >
                        <ExternalLink size={12} /> OMP Studio
                      </button>
                      <button
                        className="btn ghost sm"
                        onClick={() => void window.piStudio.app.openExternal('https://pi.dev/docs')}
                      >
                        <ExternalLink size={12} /> pi 文档
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
