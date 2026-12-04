/**
 * 对话里图片的地址处理。
 *
 * pi 的消息内容里图片是 `{ type: 'image', data: base64, mimeType }` 块，
 * 模型正文里的图片则是 markdown 的 `![](src)`，src 可能是 http、data URI、
 * Windows 绝对路径、file:// 或相对工作目录的路径。
 *
 * 渲染进程跑在 file:// 下，CSP 也只放行 'self' / data: / blob:，所以本地
 * 文件统一走主进程注册的 `pi-image://` 协议（见 main/index.ts），远程图片
 * 直接交给 <img>。
 */

/** Windows 盘符路径，例如 C:\pics\a.png 或 C:/pics/a.png */
const WINDOWS_PATH = /^[a-zA-Z]:[\\/]/u

/**
 * 本地文件统一走 `pi-image://local/?p=<编码后的绝对路径>`。
 * 不能把盘符直接写进路径：URL 规范化会把 `E:` 当成主机名 / 端口，
 * 变成 `pi-image://e/GPI/...`，文件就找不到了。放进查询参数最稳。
 */
function encodeLocalPath(path: string): string {
  return `pi-image://local/?p=${encodeURIComponent(path.replace(/\\/gu, '/'))}`
}

/** 解析 `.` / `..`，渲染层拿不到 node 的 path */
function joinPath(base: string, relative: string): string {
  const combined = `${base.replace(/\\/gu, '/').replace(/\/+$/u, '')}/${relative.replace(/\\/gu, '/')}`
  const parts: string[] = []
  for (const segment of combined.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      // 盘符单独成段（E:），不能被 .. 弹掉
      const last = parts[parts.length - 1]
      if (last && !last.endsWith(':')) parts.pop()
      continue
    }
    parts.push(segment)
  }
  const prefix = combined.startsWith('/') ? '/' : ''
  return prefix + parts.join('/')
}

/**
 * 把 markdown 里的图片地址转成 `<img>` 能加载的形式。
 * 无法识别（或缺少工作目录的相对路径）时返回 undefined，调用方降级为文字。
 */
export function resolveImageSrc(raw: string | undefined, basePath?: string): string | undefined {
  const src = (raw ?? '').trim().replace(/^<|>$/gu, '')
  if (!src) return undefined
  if (/^(?:data|blob):/iu.test(src)) return src
  if (/^https?:\/\//iu.test(src)) return src
  if (/^\/\//u.test(src)) return `https:${src}`
  if (/^file:\/\//iu.test(src)) {
    try {
      const url = new URL(src)
      const host = url.host && url.host !== 'localhost' ? `//${url.host}` : ''
      let path = decodeURIComponent(url.pathname)
      if (/^\/[a-zA-Z]:/u.test(path)) path = path.slice(1)
      return encodeLocalPath(`${host}${path}`)
    } catch {
      return undefined
    }
  }
  if (WINDOWS_PATH.test(src)) return encodeLocalPath(src)
  // tmux / 容器里常见的 /root/x.png，按绝对路径处理
  if (src.startsWith('/')) return encodeLocalPath(src)
  if (!basePath) return undefined
  return encodeLocalPath(joinPath(basePath, src))
}

/**
 * markdown 里 `![](...)` 的 Windows 路径要先把反斜杠换成正斜杠：
 * CommonMark 会把 `\_`、`\*` 当成转义，`E:\GPI\_shots\a.png` 里的
 * 下划线会被吃掉，路径就错了。只处理图片语法中的盘符 / UNC 路径。
 */
export function normalizeMarkdownImagePaths(text: string): string {
  if (!text.includes('\\')) return text
  return text.replace(/(!\[[^\]]*\]\()([^)\n]+)(\))/gu, (whole, head: string, src: string, tail: string) => {
    const target = src.trim().replace(/^<|>$/gu, '')
    if (!/^[a-zA-Z]:[\\/]/u.test(target) && !target.startsWith('\\\\')) return whole
    return `${head}${src.replace(/\\/gu, '/')}${tail}`
  })
}

/** 抽出消息内容里的图片块，压成可直接放进 <img src> 的 data URI */export function imageBlocksOf(content: unknown): string[] {
  if (typeof content === 'string' || !Array.isArray(content)) return []
  const urls: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const record = block as Record<string, unknown>
    if (record.type !== 'image') continue
    const data = typeof record.data === 'string' ? record.data : ''
    if (!data) continue
    if (data.startsWith('data:')) {
      urls.push(data)
      continue
    }
    const mimeType = typeof record.mimeType === 'string' && record.mimeType ? record.mimeType : 'image/png'
    urls.push(`data:${mimeType};base64,${data}`)
  }
  return urls
}
