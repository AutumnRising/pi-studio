import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { SmartImage } from './SmartImage'

/** 点开图片后全屏预览：点任意处或按 Esc 关闭 */
export function ImageLightbox({
  src,
  onClose
}: {
  src: string | null
  onClose: () => void
}): React.JSX.Element | null {
  useEffect(() => {
    if (!src) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [src, onClose])

  if (!src) return null
  return createPortal(
    <div className="image-lightbox" onClick={onClose} role="presentation">
      <button type="button" className="image-lightbox-close" title="关闭（Esc）" onClick={onClose}>
        <X size={16} />
      </button>
      <SmartImage src={src} alt="" onClick={(event) => event.stopPropagation()} />
    </div>,
    document.body
  )
}
