import type { BrowserWindow } from 'electron'
import { readProviderEntry, resolveSecret, type VisionCandidate } from '../modelConfig'

/**
 * 极验（GeeTest v3）「九宫格点选」验证码的自动解答。
 *
 * 实测（2026-12-08，真机 CDP 驱动）：樱花签到弹出来的**不是滑块**，是
 * 「请选中下图中所有的：<一张目标小图>」的 3×3 点选题——题目是图片，DOM 里读不到文字，
 * 所以只能看图。结构：`.geetest_item` 九个格子、`.geetest_commit` 提交（选中后去掉
 * `geetest_disable`）。
 *
 * 分工刻意切成这样：**模型只回答「点哪几格（0–8）」**，不回答像素坐标——
 * 编号是离散可校验的，坐标会因缩放/滚动而错。几何与点击全在这里做。
 *
 * 点击走 `webContents.debugger` 的 CDP `Input.dispatchMouseEvent`：这是今天实测成功的那条路，
 * 事件是可信的（isTrusted），极验的行为分析才认；DevTools 占着调试器时退回 `sendInputEvent`。
 */

/** 取九宫格与提交键的位置；面板整块也返回，用来只截验证码区域（不截整个窗口） */
const GRID_INFO = `(() => {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }
  const box = document.querySelector('.geetest_panel_box') || document.querySelector('.geetest_panel')
  const cells = Array.prototype.slice.call(document.querySelectorAll('.geetest_item'))
    .map((el) => rect(el))
    .filter((r) => r.w > 8 && r.h > 8)
  const commit = document.querySelector('.geetest_commit')
  return JSON.stringify({
    panel: box ? rect(box) : null,
    cells: cells,
    commit: commit ? rect(commit) : null,
    anyCaptcha: !!document.querySelector('.geetest_panel, .geetest_holder, .geetest_widget')
  })
})()`

/** 只准回一行 JSON。给模型的是「按行优先编号 0..8」的说明，坐标不在模型这一侧。 */
const PROMPT = [
  '这是极验(GeeTest)“选中所有符合目标的格子”验证码。',
  '顶部“请选中下图中所有的：”右边那张小图就是目标物体。',
  '下面的 3×3 网格按行优先编号 0 到 8：',
  '0 1 2',
  '3 4 5',
  '6 7 8',
  '只输出一行 JSON，形如 {"target":"目标的中文名称","cells":[编号]}，',
  '没有任何格子符合时 cells 为空数组。不要输出 JSON 以外的任何字符。'
].join('\n')

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface GridInfo {
  panel: Rect | null
  cells: Rect[]
  commit: Rect | null
  anyCaptcha?: boolean
}

export interface SolveResult {
  /** true = 已经点了格子并提交（成不成由调用方看 sign.signed） */
  ok: boolean
  /** 给人看的一句话：用了哪个模型、选了哪几格、失败原因；不含任何密钥 */
  detail: string
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 只保留合法格子编号并去重排序（模型偶尔回 9、-1、或带空格字符串） */
function parseCells(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const out = new Set<number>()
  for (const item of raw) {
    const n = typeof item === 'number' ? item : Number.parseInt(String(item), 10)
    if (Number.isInteger(n) && n >= 0 && n <= 8) out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

function extractJson(text: string): unknown | null {
  const found = /\{[\s\S]*?\}/u.exec(text)
  if (!found) return null
  try {
    return JSON.parse(found[0]) as unknown
  } catch {
    return null
  }
}

interface ChatModel {
  providerId: string
  model: string
  baseUrl: string
  api: string
  key: string
}

/**
 * 问一次图：返回要点的格子。
 *
 * 两个实测来的硬性条件：
 * - **max_tokens 要给够**（1200）：这类带思考的模型会把小预算全花在 reasoning 上，
 *   结果 content 是空串（实测 80 时就这样，白等 5 秒什么也没拿到）；
 * - content 为空时退回看 reasoning_content，里面常有 JSON。
 */
async function askCells(image: Buffer, model: ChatModel): Promise<{ cells: number[]; target: string; ms: number }> {
  const b64 = image.toString('base64')
  const anthropic = model.api === 'anthropic-messages'
  const url = anthropic
    ? `${model.baseUrl.replace(/\/+$/u, '')}/v1/messages`
    : `${model.baseUrl.replace(/\/+$/u, '')}/chat/completions`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (anthropic) {
    headers['x-api-key'] = model.key
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers.Authorization = `Bearer ${model.key}`
  }
  const body = anthropic
    ? {
        model: model.model,
        max_tokens: 1200,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } },
              { type: 'text', text: PROMPT }
            ]
          }
        ]
      }
    : {
        model: model.model,
        temperature: 0,
        max_tokens: 1200,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: PROMPT },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } }
            ]
          }
        ]
      }
  const started = Date.now()
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 120).replace(/\s+/g, ' ')}`)
  const parsed = JSON.parse(text) as {
    choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>
    content?: Array<{ text?: string }>
  }
  const message = parsed.choices?.[0]?.message
  const content = message?.content || message?.reasoning_content || parsed.content?.[0]?.text || ''
  const json = extractJson(String(content)) as { cells?: unknown; target?: unknown } | null
  if (!json) throw new Error('模型没返回 JSON：' + String(content).slice(0, 80).replace(/\s+/g, ' '))
  return {
    cells: parseCells(json.cells),
    target: typeof json.target === 'string' ? json.target.slice(0, 20) : '',
    ms: Date.now() - started
  }
}

/** 真实鼠标事件：CDP 优先（实测可行、事件可信），退路是 Electron 自己的输入通道 */
async function clickPoints(win: BrowserWindow, points: { x: number; y: number }[]): Promise<void> {
  for (const point of points) {
    const x = Math.round(point.x)
    const y = Math.round(point.y)
    try {
      const dbg = win.webContents.debugger
      let ours = false
      if (!dbg.isAttached()) {
        dbg.attach()
        ours = true
      }
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 })
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
      if (ours) dbg.detach()
    } catch {
      // DevTools 占着调试器（或者调试器不可用）：用 Electron 的输入通道，同样是原生事件
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, clickCount: 1 })
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, clickCount: 1 })
    }
    // 让极验把选中态画出来再点下一个，别让多次点击挤成一瞬
    await delay(260)
  }
}

/**
 * 解一次当前的验证码。调用方最多重试 2 轮（答错时极验会换题）。
 * 页面不是九宫格（换了别的验证方式、或者根本没弹出来）时直接返回 ok=false，不猜。
 */
export async function solveGeetestClick(
  win: BrowserWindow,
  candidates: VisionCandidate[]
): Promise<SolveResult> {
  if (win.isDestroyed()) return { ok: false, detail: '窗口已关闭' }
  const read = async (): Promise<GridInfo | null> => {
    try {
      const raw = String(await win.webContents.executeJavaScript(GRID_INFO, true))
      return JSON.parse(raw) as GridInfo
    } catch {
      return null
    }
  }
  const first = await read()
  if (!first) return { ok: false, detail: '读不到页面结构' }
  if (!first.anyCaptcha) return { ok: false, detail: '页面上没有验证码（可能没点上签到按钮）' }

  // 等九宫格真的画出来。刚点完「签到」时弹窗在淡入：实测那一刻截的图是半透明的空图，
  // 模型只能回空数组 —— 白烧一轮。所以先等结构齐了，再等一小会儿让它画完。
  let info: GridInfo | null = first
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (info?.cells?.length === 9 && info.commit && info.panel) break
    await delay(800)
    info = await read()
    if (!info) return { ok: false, detail: '页面结构读不到了' }
  }
  if (!info || info.cells?.length !== 9 || !info.commit || !info.panel) {
    return { ok: false, detail: `不是九宫格点选（格子 ${info?.cells?.length ?? 0} 个，等了 10 秒）` }
  }
  await delay(1200)

  // 隐藏窗口可能根本没在正常绘制（实测：窗口被 hide 后 CDP 截图会挂住），
  // 静默签到时窗口正是隐藏的 —— 不先显示就会拿到一张空图。
  // 显示之后不由这里收回：识别成功 finish() 会 hide，失败会走「闪出来给人」那条路。
  if (!win.isVisible()) win.showInactive()

  let image: Buffer
  try {
    const shot = await win.webContents.capturePage({
      x: Math.round(info.panel.x),
      y: Math.round(info.panel.y),
      width: Math.round(info.panel.w),
      height: Math.round(info.panel.h)
    })
    image = shot.toPNG()
  } catch (error) {
    return { ok: false, detail: '截不了图：' + (error instanceof Error ? error.message : String(error)) }
  }
  if (!image.length) return { ok: false, detail: '截图是空的' }

  // 逐个试可用且支持图片的模型：实测同一时刻可能只有一个 provider 在线，
  // 所以不能钉死某个模型，谁答得上来用谁。
  let lastError = '没有支持图片的模型（models.json 里 input 都不含 image）'
  for (const candidate of candidates.slice(0, 3)) {
    const entry = await readProviderEntry(candidate.providerId)
    const key = resolveSecret(entry?.apiKey)
    const baseUrl = entry?.baseUrl?.trim()
    if (!baseUrl || !key) {
      lastError = `provider ${candidate.providerId} 缺 Base URL 或密钥`
      continue
    }
    const model: ChatModel = {
      providerId: candidate.providerId,
      model: candidate.model,
      baseUrl,
      api: entry?.api || 'openai-completions',
      key
    }
    try {
      const answer = await askCells(image, model)
      if (!answer.cells.length) {
        lastError = `${candidate.model} 说没有目标（可能看错了）`
        continue
      }
      const points = answer.cells.map((n) => ({
        x: info.cells[n].x + info.cells[n].w / 2,
        y: info.cells[n].y + info.cells[n].h / 2
      }))
      points.push({ x: info.commit.x + info.commit.w / 2, y: info.commit.y + info.commit.h / 2 })
      await clickPoints(win, points)
      return {
        ok: true,
        detail: `识别为「${answer.target || '?'}」→ 第 ${answer.cells.join(',')} 格（${candidate.model}，${(answer.ms / 1000).toFixed(1)}s）`
      }
    } catch (error) {
      lastError = `${candidate.model}：${error instanceof Error ? error.message : String(error)}`.slice(0, 140)
    }
  }
  return { ok: false, detail: lastError }
}
