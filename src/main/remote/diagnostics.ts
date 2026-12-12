/**
 * 手机上报的诊断（异常退出 / ANR / 最近日志）在电脑上的落盘。
 *
 * 为什么要专门往电脑 POST 一份：手机上那些证据（`ApplicationExitInfo`、崩溃堆栈）本来只在手机里，
 * 而最需要看它的时刻，人往往不在手机前面。他报「点开文件就闪退」，我原来只能连上调试桥去抓，
 * 无线调试一掉就啥也拿不到，只能等下次复现。手机上报一次，之后我随时能在文件系统里读到。
 *
 * **只落文件，不做界面**：这份东西的读者是排查的人（我，或者他打开那个文件夹），
 * 不是 App 界面——所以没有「最近诊断」页面，别为此加一份 UI 契约。
 */
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { userDataDir } from '../paths'

/** 磁盘上最多留多少份（手机每次异常启动都会传一份，不设限会一直攒） */
const KEEP = 40
/** 一包的上限。手机侧自己已经裁过（堆栈/日志各截断），这里只是兜一道，别让磁盘被当日志堆 */
const MAX_BYTES = 200 * 1024

export function diagnosticsDir(): string {
  return join(userDataDir(), 'device-diagnostics')
}

/** 只留文件名里出现过的字符——设备名是从 UA 拼出来的，不能直接当文件名 */
function slug(input: string): string {
  return (input || 'device').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'device'
}

/**
 * 存一份上报。返回文件名（给手机回执，让它能说出「已存到电脑的 xxx」）。
 * 文件名用 **UTC** 时刻：排查时和他说的「刚才 14:40」对照要在同一口径上，
 * 本机是 UTC+8，用本地时间命名反而会让两边看着差 8 小时。
 */
export async function saveDeviceReport(
  device: { id: string; name?: string },
  payload: unknown
): Promise<{ file: string; bytes: number } | { error: string }> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { error: '上报内容不是一个对象' }
  }
  const wrapped = {
    receivedAt: new Date().toISOString(),
    device: { id: device.id, name: device.name ?? '' },
    report: payload
  }
  let body: string
  try {
    body = JSON.stringify(wrapped, null, 2)
  } catch {
    return { error: '上报内容无法序列化' }
  }
  const bytes = Buffer.byteLength(body)
  if (bytes > MAX_BYTES) return { error: `上报太大（${bytes} 字节），手机上先少取一些` }

  const dir = diagnosticsDir()
  await mkdir(dir, { recursive: true })
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:]/g, '-')
  const name = `${stamp}T${slug(device.name || device.id)}.json`
  await writeFile(join(dir, name), body, 'utf8')
  await prune(dir)
  return { file: name, bytes }
}

/** 按文件名排序删到只剩 KEEP 份（文件名带时刻，名字顺序就是时间顺序） */
async function prune(dir: string): Promise<void> {
  try {
    const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
    if (names.length <= KEEP) return
    for (const n of names.slice(0, names.length - KEEP)) {
      await unlink(join(dir, n)).catch(() => undefined)
    }
  } catch {
    // 清理失败不影响这次落盘
  }
}
