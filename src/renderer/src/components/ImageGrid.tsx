import { useState } from 'react'
import { cn } from '../lib/utils'
import { ImageLightbox } from './ImageLightbox'
import { SmartImage } from './SmartImage'

/** 消息 / 工具结果里的图片缩略图，点击可放大预览 */
export function ImageGrid({
  images,
  className
}: {
  images: string[]
  className?: string
}): React.JSX.Element {
  const [active, setActive] = useState<string | null>(null)
  return (
    <>
      <div className={cn('image-grid', className)}>
        {images.map((src, index) => (
          <button
            key={index}
            type="button"
            className="image-thumb"
            title="点击放大"
            onClick={() => setActive(src)}
          >
            <SmartImage src={src} alt="" />
          </button>
        ))}
      </div>
      <ImageLightbox src={active} onClose={() => setActive(null)} />
    </>
  )
}
