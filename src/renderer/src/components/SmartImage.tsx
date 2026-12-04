import { useEffect, useState } from 'react'
import type { MouseEvent } from 'react'

/**
 * 图片加载：本地文件走 pi-image://，远程 http(s) 先直接加载，
 * 失败时交给主进程代取（file:// 页面加载 http 图片会被 Chromium 拦掉）。
 */
export function SmartImage({
  src,
  alt,
  className,
  title,
  onClick
}: {
  src: string
  alt?: string
  className?: string
  title?: string
  onClick?: (event: MouseEvent<HTMLImageElement>) => void
}): React.JSX.Element {
  const [current, setCurrent] = useState(src)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setCurrent(src)
    setFailed(false)
  }, [src])

  const handleError = (): void => {
    if (current === src && /^https?:\/\//iu.test(src)) {
      void window.piStudio.image
        .remote(src)
        .then((dataUrl) => setCurrent(dataUrl))
        .catch(() => setFailed(true))
      return
    }
    setFailed(true)
  }

  if (failed) return <span className="md-image-fallback">[图片加载失败{alt ? `：${alt}` : ''}]</span>

  return (
    <img
      className={className}
      src={current}
      alt={alt ?? ''}
      title={title}
      onClick={onClick}
      onError={handleError}
    />
  )
}
