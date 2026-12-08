import { BrowserWindow, Notification, app, session } from 'electron'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SakuraSignStatus } from '../../shared/types'

/**
 * 签到必须过 GeeTest：`GET /cgi/v4/user/sign?gt` 会下发 gt/challenge，
 * 没有 validate 的请求会被服务端拒掉。所以这里不存账号密码、也不做验证码识别，
 * 而是把官网登录页塞进一个独立的持久化会话窗口：
 *   - 第一次登录（含验证码）由人完成一次，cookie 存在 persist:sakura 里长期复用
 *   - 之后每天定时静默打开页面、自动点一下「签到」；
 *     遇到滑块就把窗口闪出来 + 系统通知，拖完自动识别并收起
 *
 * 2026-12-08 加了一层优先走的「直接调接口」（见 signViaApi）：实测官方
 * `api.natfrp.com/v4/user/sign` 存在但「仅支持 SESSION 鉴权」（访问密钥会被拒），
 * 而 persist:sakura 里正好有那份登录态——能走成就完全不需要窗口、不需要过滑块。
 */
const PARTITION = 'persist:sakura'
const USER_PAGE = 'https://www.natfrp.com/user/'
/** 官方签到接口（要 SESSION，不吃访问密钥） */
const SIGN_API = 'https://api.natfrp.com/v4/user/sign'
/** 点击签到后等验证码/请求完成的时间 */
const CLICK_GRACE = 6000
/** 等人工过验证码的时间：拖完会被轮询发现，不必重新点按钮 */
const MANUAL_TIMEOUT = 8 * 60_000
/** 单次页面加载上限，避免网络卡住时整个流程挂死 */
const LOAD_TIMEOUT = 25_000
/** 调度轮询间隔：短轮询比一个几小时的 setTimeout 更抗休眠与改系统时间 */
const TICK = 30_000
/** 到点后的随机抖动上限（分钟） */
const JITTER_MINUTES = 3

export type SignState = SakuraSignStatus['state']

interface SignHooks {
  onChange: (status: SakuraSignStatus) => void
}

interface PageUserInfo {
  ok: boolean
  status?: number
  error?: string
  data?: {
    id?: number
    name?: string
    sign?: { signed?: boolean; days?: number; traffic?: number; last?: number }
  }
  raw?: unknown
}

const READ_INFO = `(async () => {
  try {
    const res = await fetch('/cgi/v4/user/info', {
      credentials: 'include',
      headers: { accept: 'application/json' }
    })
    const text = await res.text()
    let body = null
    try { body = JSON.parse(text) } catch (error) {
      return { ok: false, status: res.status, error: 'non-json' }
    }
    return { ok: res.ok, status: res.status, data: body && body.data ? body.data : body }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
})()`

/**
 * 找签到按钮。
 * 以前只认几个精确文案（怕误点「签到记录」这类跳转），但实测真实文案是
 * 「点击这里签到」（截图里的绿色按钮），精确匹配会一个都匹配不上，定时任务就永远
 * 停在「没找到签到按钮」。改成：只从可点元素里找，含「签到」就候选，带「点击/立即」
 * 优先，同时排除带「记录/统计/说明/规则/历史」的跳转类（卡片标题「每日签到」是标题
 * 元素、不在可点选择器里，不会被误点）。
 */
const CLICK_SIGN = `(() => {
  const bad = /记录|统计|说明|规则|历史|中心|帮助/
  const clean = (el) => String(el.textContent || '').replace(/\\s+/g, '').slice(0, 24)
  const nodes = Array.prototype.slice.call(
    document.querySelectorAll('button, a, [role="button"], [class*="btn"], [class*="button"]')
  )
  let fallback = null
  for (const el of nodes) {
    const text = clean(el)
    if (!text || text.indexOf('签到') < 0 || bad.test(text)) continue
    if (el.disabled) continue
    if (/点击|立即|马上|现在/.test(text)) {
      el.click()
      return 'clicked:' + text
    }
    if (!fallback) fallback = el
  }
  if (fallback) {
    const text = clean(fallback)
    fallback.click()
    return 'clicked:' + text
  }
  return 'no-button'
})()`

/**
 * 验证码那一块到底长什么样：把页面上所有像验证码的节点连几何信息一起吐出来。
 * GeeTest 的 class 名随版本变，不靠猜，先把现场存下来再写自动拖动的代码。
 */
const DUMP_CAPTCHA = `(() => {
  const clsOf = (el) => (typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class')) || '')
  const pick = (el) => {
    const r = el.getBoundingClientRect()
    return {
      tag: el.tagName.toLowerCase(),
      cls: clsOf(el).slice(0, 120),
      id: el.id || '',
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      bg: String(getComputedStyle(el).backgroundImage || '').slice(0, 160),
      src: String(el.getAttribute && el.getAttribute('src') || '').slice(0, 160),
      text: (el.textContent || '').replace(/\\s+/g, ' ').slice(0, 40)
    }
  }
  const hit = (el) => /geetest|captcha|slider|slide|verify/i.test(
    el.tagName + ' ' + clsOf(el) + ' ' + (el.id || '') + ' ' + (el.getAttribute && el.getAttribute('src') || '')
  )
  const nodes = Array.prototype.slice.call(document.querySelectorAll('*')).filter(hit).slice(0, 40).map(pick)
  const clickable = Array.prototype.slice.call(document.querySelectorAll('button, a, [role="button"], [class*="btn"]')).slice(0, 40).map(pick)
  return JSON.stringify({ url: location.href, hit: nodes.length, nodes: nodes, clickable: clickable }).slice(0, 9000)
})()`

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 形如 2026-12-08；签到状态落盘时用来判「这条文案是不是今天的」 */
export function dayKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function normalize(info: PageUserInfo): { signed: boolean; days: number; traffic: number; loggedIn: boolean } {
  const sign = info.data?.sign ?? {}
  return {
    signed: sign.signed === true,
    days: Number(sign.days ?? 0),
    traffic: Number(sign.traffic ?? 0),
    loggedIn: Number(info.data?.id ?? 0) > 0
  }
}

export class SakuraSign {
  private win: BrowserWindow | null = null
  private current: SakuraSignStatus = {
    state: 'idle',
    message: '',
    lastAt: 0,
    lastTryAt: 0,
    nextRunAt: 0,
    signedToday: false,
    days: 0,
    traffic: 0
  }
  private busy = false
  private timer: NodeJS.Timeout | null = null
  /** 精确到点的单次定时器；30 秒的 ticker 只当兜底（休眠/改时间） */
  private kick: NodeJS.Timeout | null = null
  /** 超时后仍然盯着窗口：用户晚一点拖完滑块也能被记上 */
  private watch: NodeJS.Timeout | null = null
  /** 下一次定时执行的时间戳；0 表示没排（开关关着） */
  private nextAt = 0
  /** 已经跑过定时任务的日期（key 形如 2026-11-30），防止同一天重复触发 */
  private runDay = ''
  private jitter = 0
  private jitterDay = ''
  private at = '09:30'
  private enabled = false
  /** 到点执行一次；runner 由 RemoteManager 提供，负责先查 API */
  private runner: (() => Promise<void>) | null = null

  constructor(private hooks: SignHooks) {}

  get status(): SakuraSignStatus {
    return { ...this.current }
  }

  private emit(patch: Partial<SakuraSignStatus>): void {
    this.current = { ...this.current, ...patch }
    this.hooks.onChange({ ...this.current })
  }

  private notify(title: string, body: string): void {
    try {
      if (!Notification.isSupported()) return
      new Notification({ title, body }).show()
    } catch {
      // 通知只是锦上添花，失败不影响签到
    }
  }

  /** 需要人看一眼：窗口弹到前台 + 任务栏闪烁 + 系统通知 */
  private callAttention(win: BrowserWindow, title: string, body: string): void {
    try {
      win.show()
      win.focus()
      win.flashFrame(true)
      win.once('focus', () => {
        if (!win.isDestroyed()) win.flashFrame(false)
      })
    } catch {
      // 窗口可能已经被用户关掉
    }
    this.notify(title, body)
  }

  private ensureWindow(show: boolean): BrowserWindow {
    const alive = this.win && !this.win.isDestroyed()
    if (alive) {
      if (show) {
        this.win!.show()
        this.win!.focus()
      }
      return this.win!
    }
    const win = new BrowserWindow({
      width: 1000,
      height: 780,
      show,
      title: '樱花 frp',
      autoHideMenuBar: true,
      backgroundColor: '#0f1115',
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    win.on('closed', () => {
      // 用户主动关窗时，正在等待的签到会被 readInfo 的存活检查终止
      if (this.win === win) this.win = null
    })
    win.webContents.setWindowOpenHandler(({ url }) => {
      // 登录会跳到 openid.13a.com，同窗口打开，别弹新窗把自己搞丢
      void this.safeLoad(win, url).catch(() => undefined)
      return { action: 'deny' }
    })
    this.win = win
    return win
  }

  /** 未登录时 /user/ 会 302 到登录页，Electron 把这当成 ERR_ABORTED，属于正常导航 */
  private async safeLoad(win: BrowserWindow, url: string): Promise<void> {
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      if (!win.isDestroyed()) win.webContents.stop()
    }, LOAD_TIMEOUT)
    try {
      await win.loadURL(url)
      if (timedOut) throw new Error('页面加载超时，请检查网络或代理')
    } catch (error) {
      if (timedOut) throw new Error('页面加载超时，请检查网络或代理')
      const message = error instanceof Error ? error.message : String(error)
      if (!/ERR_ABORTED/u.test(message)) throw error
    } finally {
      clearTimeout(timer)
    }
  }

  /** 首次使用：让人在窗口里把账号密码 + 验证码过一遍 */
  async openLogin(): Promise<void> {
    const win = this.ensureWindow(true)
    this.emit({ state: 'idle', message: '请在窗口里登录樱花账号，登录一次即可长期复用' })
    if (!win.webContents.getURL()) await this.safeLoad(win, USER_PAGE)
  }

  private async loadUserPage(win: BrowserWindow): Promise<void> {
    if (!win.webContents.getURL().startsWith('https://www.natfrp.com/')) {
      await this.safeLoad(win, USER_PAGE)
    }
    // SPA 首屏之后才发 /cgi 请求，给一点渲染时间
    await delay(1800)
  }

  private async readInfo(win: BrowserWindow): Promise<PageUserInfo> {
    if (win.isDestroyed()) return { ok: false, error: 'window-closed' }
    // 登录会跳到 openid.13a.com，此时同源 /cgi 请求会打到登录站上，直接跳过等跳回来
    if (!win.webContents.getURL().startsWith('https://www.natfrp.com/')) {
      return { ok: false, error: 'not-on-site' }
    }
    try {
      return (await win.webContents.executeJavaScript(READ_INFO, true)) as PageUserInfo
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 轮询到满足条件、窗口被关掉或超时 */
  private async waitFor(
    win: BrowserWindow,
    test: (state: ReturnType<typeof normalize>) => boolean,
    timeout: number
  ): Promise<boolean> {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (win.isDestroyed()) return false
      const info = await this.readInfo(win)
      if (test(normalize(info))) return true
      await delay(2500)
    }
    return false
  }

  /** 把已经在跑的窗口提到前面（用户又点了一次「立即签到」） */
  private raiseWindow(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.show()
    this.win.focus()
    this.win.flashFrame(false)
  }

  /** 定时任务开始时的第一行状态：也用来记录「上次尝试」时间 */
  touchAttempt(): void {
    this.emit({ lastTryAt: Date.now(), state: 'running', message: '正在检查签到状态…' })
  }

  /** 定时探接口时发现今天已经签过：直接落状态，不碰窗口 */
  markSigned(message: string, days: number, traffic: number): void {
    this.emit({ state: 'done', signedToday: true, days, traffic, lastAt: Date.now(), message })
  }

  /**
   * 不开窗口，直接用 persist:sakura 的登录态调官方签到接口。
   *
   * 为什么可能成：`api.natfrp.com/v4/user/sign` 实测「仅支持 SESSION 鉴权」——它要的是
   * 网页登录态而不是访问密钥，而登录态正好存在这个分区里；走成就不需要窗口、不需要滑块。
   * 为什么可以盲试：失败只是多一个请求，调用方仍会回落到原来的窗口流程。
   * 不拿响应文案当成功（服务端说成功不等于记了账）：只报「请求成没发出去 + 服务端说了什么」，
   * 由调用方拿访问密钥查权威状态确认。cookie 值不进任何日志与提示文案。
   */
  async signViaApi(): Promise<{ attempted: boolean; detail: string }> {
    try {
      // 实测按 api 子域过滤只拿到很少（登录 cookie 很可能是 host-only 只属于 www），
      // 拿不到 SESSION 就是那句「仅支持 SESSION 鉴权」。所以取 www 那份登录态再发一次：
      // 头部是我们自己拼的，服务端认不认只试一次就知道，不行就丢掉这条路。
      const jar = session.fromPartition(PARTITION)
      const scoped = await jar.cookies.get({ url: SIGN_API })
      const www = await jar.cookies.get({ url: USER_PAGE })
      const cookies = scoped.length >= www.length ? scoped : www
      if (!cookies.length) return { attempted: false, detail: '没有可用的网页登录态' }
      const names = cookies.map((item) => item.name).slice(0, 4).join(',')
      const res = await fetch(SIGN_API, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          origin: 'https://www.natfrp.com',
          referer: USER_PAGE,
          cookie: cookies.map((item) => `${item.name}=${item.value}`).join('; ')
        },
        signal: AbortSignal.timeout(20_000)
      })
      const text = String(await res.text().catch(() => '')).slice(0, 120).replace(/\s+/g, ' ')
      // cookie 只写名字不写值（值就是凭据，不能出现在界面与日志里）
      return {
        attempted: true,
        detail: ('接口 HTTP ' + res.status + ' cookie:' + names + ' ' + text).slice(0, 200)
      }
    } catch (error) {
      return { attempted: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * 跑一次签到。
   * interactive=true 表示用户点了「立即签到」，窗口一直显示；
   * 定时任务用 false，只有需要人工过验证码时才把窗口闪出来。
   * hint：接口那条路没走成时传进来的原因，写进状态文案，界面上能看出为什么降级了。
   */
  async checkin(options: { interactive: boolean; hint?: string }): Promise<SakuraSignStatus> {
    if (this.busy) {
      // 定时任务正在等滑块时用户点了「立即签到」：把窗口提到前面就够了
      if (options.interactive) this.raiseWindow()
      return this.status
    }
    this.busy = true
    this.stopWatch()
    const win = this.ensureWindow(options.interactive)
    this.emit({
      lastTryAt: Date.now(),
      state: 'running',
      message: options.hint
        ? ('接口没签成（' + options.hint.slice(0, 90) + '），改用页面流程…')
        : '正在检查签到状态…'
    })
    try {
      await this.loadUserPage(win)
      let state = normalize(await this.readInfo(win))

      if (!state.loggedIn) {
        this.callAttention(win, '樱花签到：需要先登录', '登录态可能过期了，在窗口里登录一次即可，之后每天都会自动签到')
        this.emit({ state: 'waiting', message: '还没登录，请在窗口里登录樱花账号' })
        // 登录完成后 cookie 生效，继续往下走
        const ok = await this.waitFor(win, (next) => next.loggedIn, MANUAL_TIMEOUT)
        if (!ok) {
          this.emit({ state: 'error', message: '登录超时，请点「登录樱花」重新登录一次' })
          return this.status
        }
        state = normalize(await this.readInfo(win))
      }

      if (state.signed) {
        this.emit({
          state: 'done',
          signedToday: true,
          days: state.days,
          traffic: state.traffic,
          lastAt: Date.now(),
          message: `今天已经签到过了，连续 ${state.days} 天`
        })
        if (!options.interactive) win.hide()
        return this.status
      }

      this.emit({ state: 'running', message: '正在签到…' })
      let clicked = false
      try {
        clicked = String(await win.webContents.executeJavaScript(CLICK_SIGN, true)).startsWith('clicked')
      } catch {
        clicked = false
      }
      if (clicked) await delay(CLICK_GRACE)

      if (await this.waitFor(win, (next) => next.signed, clicked ? 4000 : 1500)) {
        return this.finish(win, options.interactive)
      }

      // 需要人工过验证码：先取证（截图 + 节点结构），再把窗口闪出来 + 通知，拖完会被轮询捕获
      const evidence = await this.captureEvidence(
        win,
        '需要人工验证码（已点按钮=' + String(clicked) + '）' + (options.hint ? '；' + options.hint : '')
      )
      const ask = clicked ? '需要完成验证码，请在弹出的窗口里拖动滑块' : '没找到签到按钮，请在窗口里手动点一下签到'
      this.callAttention(
        win,
        '樱花签到：需要拖一下滑块',
        clicked ? '签到窗口已经打开，拖完滑块会自动完成' : '窗口里没找到签到按钮，请手动点一下签到'
      )
      this.emit({
        state: 'waiting',
        message: ask + (evidence ? '（已截图存证 ' + evidence + '）' : '')
      })
      if (await this.waitFor(win, (next) => next.signed, MANUAL_TIMEOUT)) {
        return this.finish(win, options.interactive)
      }

      // 不关窗口、不判失败：用户随时拖完都能被下面的监视器捕捉到
      this.emit({ state: 'waiting', message: '还在等你过验证码，窗口留着，拖完会自动记上' })
      this.startWatch(win)
      return this.status
    } catch (error) {
      this.emit({
        state: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
      return this.status
    } finally {
      this.busy = false
    }
  }

  /**
   * 把需要人工的那一瞬间留下来：截图 + 像验证码的那些节点（带几何信息）。
   *
   * 为什么要取证：自动拖滑块必须知道真实的 DOM 结构与像素位置，而 GeeTest 只在被要求验证码时
   * 才出现、class 名又随版本变——靠猜写代码会反复错。先留现场，下一轮照着真实数据写。
   * （用户提的「抓不到就截图去对照验证」就是这个意思。）
   */
  private async captureEvidence(win: BrowserWindow, why: string): Promise<string> {
    try {
      const dir = join(app.getPath('userData'), 'sign-evidence')
      mkdirSync(dir, { recursive: true })
      const stamp = dayKey(new Date()) + '-' + String(Date.now()).slice(-6)
      // 等窗口真的画出来：隐藏/刚开始时 capturePage 可能拍到空白
      await delay(600)
      const image = await win.webContents.capturePage()
      writeFileSync(join(dir, stamp + '.png'), image.toPNG())
      const dom = await win.webContents.executeJavaScript(DUMP_CAPTCHA, true).catch((error) => String(error))
      writeFileSync(join(dir, stamp + '.txt'), why + '\n' + String(dom) + '\n')
      this.pruneEvidence(dir)
      return 'sign-evidence/' + stamp + '.png'
    } catch {
      // 取证失败不影响签到本身
      return ''
    }
  }

  /** 取证文件只留最近 5 组（一组两个：png + txt） */
  private pruneEvidence(dir: string): void {
    try {
      const stale = readdirSync(dir)
        .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
        .sort((a, b) => b.at - a.at)
        .slice(10)
      for (const item of stale) rmSync(join(dir, item.name), { force: true })
    } catch {
      // 清理失败无所谓
    }
  }

  private async finish(win: BrowserWindow, interactive: boolean): Promise<SakuraSignStatus> {
    const done = normalize(await this.readInfo(win))
    this.emit({
      state: 'done',
      signedToday: true,
      days: done.days,
      traffic: done.traffic,
      lastAt: Date.now(),
      message: `签到成功${done.traffic ? `，获得 ${(done.traffic / 1024 ** 3).toFixed(2)} GiB` : ''}`
    })
    if (!interactive && !win.isDestroyed()) win.hide()
    return this.status
  }

  /** 超时后继续盯 30 分钟：窗口还在、用户晚点拖完滑块，也能自动记账 */
  private startWatch(win: BrowserWindow): void {
    this.stopWatch()
    const deadline = Date.now() + 30 * 60_000
    this.watch = setInterval(() => {
      if (win.isDestroyed() || Date.now() > deadline) {
        this.stopWatch()
        return
      }
      void this.readInfo(win).then((info) => {
        if (!normalize(info).signed) return
        this.stopWatch()
        void this.finish(win, false)
      })
    }, 60_000)
  }

  private stopWatch(): void {
    if (!this.watch) return
    clearInterval(this.watch)
    this.watch = null
  }

  /** 用官网的登录态直接读一次状态，不开窗口、不做签到，用于界面展示 */
  async peek(): Promise<SakuraSignStatus> {
    const win = this.ensureWindow(false)
    try {
      await this.loadUserPage(win)
      const info = await this.readInfo(win)
      const state = normalize(info)
      this.emit({
        signedToday: state.signed,
        days: state.days,
        traffic: state.traffic,
        message: state.loggedIn ? '' : '未登录'
      })
    } catch {
      // 静默：只是刷新展示
    }
    return this.status
  }

  setRunner(runner: () => Promise<void>): void {
    this.runner = runner
  }

  schedule(enabled: boolean, at: string): void {
    this.enabled = enabled
    this.at = /^\d{1,2}:\d{2}$/u.test(at) ? at : '09:30'
    this.planNext()
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), TICK)
    }
  }

  private setNext(value: number): void {
    if (this.nextAt === value) return
    this.nextAt = value
    this.emit({ nextRunAt: value })
    this.armKick()
  }

  private armKick(): void {
    if (this.kick) {
      clearTimeout(this.kick)
      this.kick = null
    }
    if (!this.enabled || !this.nextAt) return
    // setTimeout 的单次上限约 24.8 天，这里最长也就一天，顺手夹一下
    const wait = Math.min(Math.max(1000, this.nextAt - Date.now()), 2_147_000_000)
    this.kick = setTimeout(() => void this.tick(), wait)
  }

  /**
   * 算出下一次该跑的时间。
   * 今天这个点已经过了、但今天还没跑过 → 尽快补一次（应用启动晚了 / 刚休眠唤醒）。
   */
  private planNext(): void {
    if (!this.enabled) {
      this.setNext(0)
      return
    }
    const [hour, minute] = this.at.split(':').map((part) => Number(part))
    const now = new Date()
    const target = new Date(now)
    target.setHours(hour, minute, 0, 0)
    if (target.getTime() <= Date.now()) {
      if (this.runDay !== dayKey(now)) {
        this.setNext(Date.now() + 8000)
        return
      }
      target.setDate(target.getDate() + 1)
    }
    const key = dayKey(target)
    if (this.jitterDay !== key) {
      this.jitterDay = key
      this.jitter = Math.floor(Math.random() * JITTER_MINUTES * 60_000)
    }
    this.setNext(Math.max(Date.now() + 20_000, target.getTime() + this.jitter))
  }

  private async tick(): Promise<void> {
    if (!this.enabled || !this.nextAt) return
    if (Date.now() < this.nextAt) {
      // 兜底 ticker 提前醒了（改过系统时间之类），重新精确排一次
      this.armKick()
      return
    }
    const day = dayKey(new Date(this.nextAt))
    if (this.runDay === day) {
      this.planNext()
      return
    }
    // 先记账再执行：签到过程可能几分钟，期间不能再被触发一次
    this.runDay = day
    this.planNext()
    if (!this.runner) return
    try {
      await this.runner()
    } catch {
      // runner 内部自己会写状态，这里只保证定时器不中断
    }
  }

  dispose(): void {
    this.stopWatch()
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.kick) {
      clearTimeout(this.kick)
      this.kick = null
    }
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }
}
