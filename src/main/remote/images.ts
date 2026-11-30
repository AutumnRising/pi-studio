import { createHash } from 'node:crypto'
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 只接受位图，SVG 带脚本，直出会给手机端带来 XSS 风险 */
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

const NAME_RE = /^[a-f0-9]{40}\.(?:jpg|png|webp|gif)$/u
const MAX_FILES = 240

export function imageMime(value: unknown): string | undefined {
  const mime = String(value ?? '')
    .toLowerCase()
    .split(';')[0]
    .trim()
  return EXT[mime] ? mime : undefined
}

function mimeOfName(name: string): string | undefined {
  const ext = name.slice(name.lastIndexOf('.') + 1)
  for (const [mime, value] of Object.entries(EXT)) if (value === ext) return mime
  return undefined
}

/**
 * 手机端图片的落盘仓库：内容寻址（sha1 文件名），同一张图只存一份，
 * 消息里只引用 `/api/image/<name>`，避免每次轮询把 base64 重发一遍。
 */
export class RemoteImages {
  private ready: Promise<void> | null = null

  constructor(private dir: string) {}

  private ensure(): Promise<void> {
    this.ready ??= mkdir(this.dir, { recursive: true })
      .then(() => undefined)
      .catch(() => undefined)
    return this.ready
  }

  /** base64 → 文件名；格式不支持或数据为空时返回 undefined（该图被跳过，不影响消息） */
  async save(data: unknown, mimeType: unknown): Promise<string | undefined> {
    const mime = imageMime(mimeType)
    if (!mime || typeof data !== 'string' || !data) return undefined
    const buffer = Buffer.from(data, 'base64')
    if (!buffer.length) return undefined
    const name = `${createHash('sha1').update(buffer).digest('hex')}.${EXT[mime]}`
    await this.ensure()
    const file = join(this.dir, name)
    const existing = await stat(file).catch(() => null)
    if (existing && existing.size > 0) return name
    const ok = await writeFile(file, buffer).then(
      () => true,
      () => false
    )
    if (!ok) return undefined
    void this.prune()
    return name
  }

  resolve(name: string): { file: string; mime: string } | undefined {
    if (!NAME_RE.test(name)) return undefined
    const mime = mimeOfName(name)
    if (!mime) return undefined
    return { file: join(this.dir, name), mime }
  }

  /** 只保留最近的若干张，长期使用也不会把磁盘堆满 */
  private async prune(): Promise<void> {
    try {
      const names = await readdir(this.dir)
      if (names.length <= MAX_FILES) return
      const files = await Promise.all(
        names.map(async (name) => {
          const info = await stat(join(this.dir, name)).catch(() => null)
          return { name, at: info?.mtimeMs ?? 0 }
        })
      )
      files.sort((a, b) => b.at - a.at)
      await Promise.all(
        files.slice(MAX_FILES).map((item) => unlink(join(this.dir, item.name)).catch(() => undefined))
      )
    } catch {
      // 清理失败不影响收发
    }
  }
}
