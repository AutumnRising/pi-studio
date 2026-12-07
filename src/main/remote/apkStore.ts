/**
 * 手机端安装包的存放与更新。
 *
 * 为什么要有这个模块：安装包原本只躺在 asar 的 `resources/` 里，手机想更新 App
 * 就得连桌面端一起重装——而手机 App 的更新频率远高于桌面端。现在改成两级来源：
 *
 *   1. `userData/remote/`（桌面端自己下载的，可随时替换）
 *   2. asar 里的 `resources/`（出厂自带，只作兜底）
 *
 * 于是「更新手机端」= 桌面端从 GitHub Release 拉一个新 apk 放进 userData，
 * 桌面端本身一个字节都不用动。`/app.apk` 与手机「检查更新」都走这里的解析结果。
 *
 * 版本元数据不解析 apk（没有 aapt），读同名 `.json`；那份 json 由
 * `scripts/build-apk.mjs` 生成，并由 CI 作为 `pi-remote-latest.json` 一起发布。
 */
import { app, net } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { userDataDir } from '../paths'
import { downloadFrom } from './tunnel'

/** 最新发布版的清单；GitHub 会把 latest 重定向到最新 release 的资产，不用查 API、也没有速率限制 */
export const LATEST_URL = 'https://github.com/AutumnRising/pi-studio/releases/latest/download/pi-remote-latest.json'

/** 手机 App 的固定资产名前缀，桌面端页面上会原样展示 */
const APK_FILE = 'pi-studio-remote.apk'
const META_FILE = 'pi-studio-remote.apk.json'
/** 小于这个大小一定是错误页或半截文件，别把它当成安装包发给手机 */
const MIN_APK_SIZE = 200 * 1024

export interface ApkInfo {
  versionName: string
  versionCode: number
  size: number
  builtAt: number
  /** downloaded = 桌面端拉的那份；bundled = 安装包里带的出厂那份 */
  source: 'downloaded' | 'bundled'
  file: string
}

export interface ApkLatest {
  versionName: string
  versionCode: number
  builtAt: number
  size: number
  /** release 里的资产名，例如 pi-remote-3.0.1.apk */
  file: string
  sha256?: string
}

export interface ApkStatus {
  current: ApkInfo | null
  latest: ApkLatest | null
  hasUpdate: boolean
  /** 能不能自动更新（用户手填过安装包路径时这里给 false 并说明原因） */
  auto: boolean
  error?: string
}

export function downloadedDir(): string {
  return join(userDataDir(), 'remote')
}

async function readOne(dir: string, source: ApkInfo['source']): Promise<ApkInfo | null> {
  try {
    const meta = JSON.parse(await readFile(join(dir, META_FILE), 'utf8')) as Record<string, unknown>
    const file = join(dir, APK_FILE)
    const info = await stat(file)
    const versionCode = Number(meta.versionCode)
    if (!info.isFile() || !Number.isFinite(versionCode) || versionCode <= 0) return null
    return {
      versionName: String(meta.versionName ?? ''),
      versionCode,
      size: info.size,
      builtAt: Number(meta.builtAt) || 0,
      source,
      file
    }
  } catch {
    return null
  }
}

/** 当前对外提供的那份手机包：下载过的优先，没有就用安装包里那份 */
export async function readApkInfo(): Promise<ApkInfo | null> {
  return (
    (await readOne(downloadedDir(), 'downloaded')) ||
    (await readOne(join(app.getAppPath(), 'resources'), 'bundled'))
  )
}

/** `/app.apk` 要发的那个文件；没有返回 null，由调用方给 404 文案 */
export async function apkFile(): Promise<string | null> {
  return (await readApkInfo())?.file ?? null
}

function normalizeLatest(raw: Record<string, unknown>): ApkLatest | null {
  const versionCode = Number(raw.versionCode)
  const file = String(raw.file ?? '')
  if (!Number.isFinite(versionCode) || versionCode <= 0 || !/^[\w.-]+\.apk$/.test(file)) return null
  return {
    versionName: String(raw.versionName ?? ''),
    versionCode,
    builtAt: Number(raw.builtAt) || 0,
    size: Number(raw.size) || 0,
    file,
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : undefined
  }
}

async function fetchLatest(): Promise<ApkLatest> {
  const response = await net.fetch(LATEST_URL, {
    cache: 'no-store',
    headers: { accept: 'application/json', 'user-agent': 'pi-studio' },
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const latest = normalizeLatest((await response.json()) as Record<string, unknown>)
  if (!latest) throw new Error('清单内容不对，缺少 versionCode 或资产名')
  return latest
}

/**
 * 查一次有没有更新。
 * 拿不到清单不算错——离线、被墙、还没发过版都会走到这里，页面上显示原因就行。
 */
export async function checkApkUpdate(): Promise<ApkStatus> {
  const current = await readApkInfo()
  try {
    const latest = await fetchLatest()
    return {
      current,
      latest,
      hasUpdate: !current || latest.versionCode > current.versionCode,
      auto: true
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      current,
      latest: null,
      hasUpdate: false,
      auto: true,
      error: `拿不到最新版信息：${message}`
    }
  }
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * 把最新版拉到 `userData/remote/`。
 * 先下成 `.download` 再改名：中途断网不会留下半截 apk 让手机装到坏包。
 */
export async function downloadApk(
  onProgress?: (received: number, total: number, speed: number) => void
): Promise<{ ok: boolean; error?: string; version?: string; versionCode?: number }> {
  try {
    const latest = await fetchLatest()
    const dir = downloadedDir()
    await mkdir(dir, { recursive: true })
    const target = join(dir, APK_FILE)
    const temp = `${target}.download`
    const url = `https://github.com/AutumnRising/pi-studio/releases/latest/download/${latest.file}`

    await downloadFrom(url, temp, (received, total, speed) => onProgress?.(received, total || latest.size, speed))

    const size = (await stat(temp)).size
    if (size < MIN_APK_SIZE) throw new Error(`文件只有 ${Math.round(size / 1024)} KB，不是完整的安装包`)
    if (latest.size && Math.abs(size - latest.size) > 1024) {
      throw new Error(`大小对不上（清单 ${latest.size}，实到 ${size}）`)
    }
    if (latest.sha256) {
      const actual = await sha256(temp)
      if (actual !== latest.sha256.toLowerCase()) throw new Error('校验失败，下载可能被中间层改过，请重试')
    }

    await unlink(target).catch(() => undefined)
    await rename(temp, target)
    await writeFile(
      join(dir, META_FILE),
      `${JSON.stringify({ versionName: latest.versionName, versionCode: latest.versionCode, size, builtAt: latest.builtAt }, null, 2)}\n`,
      'utf8'
    )
    return { ok: true, version: latest.versionName, versionCode: latest.versionCode }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 回到安装包里那份（比如下载的这份有问题时） */
export async function resetApk(): Promise<void> {
  const dir = downloadedDir()
  await rm(join(dir, APK_FILE), { force: true }).catch(() => undefined)
  await rm(join(dir, META_FILE), { force: true }).catch(() => undefined)
  await rm(`${dir}/${APK_FILE}.download`, { force: true }).catch(() => undefined)
}
