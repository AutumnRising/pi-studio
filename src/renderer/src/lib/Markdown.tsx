import { memo, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/common'
import { Check, Copy } from 'lucide-react'
import { resolveImageSrc, normalizeMarkdownImagePaths } from './images'
import { ImageLightbox } from '../components/ImageLightbox'
import { SmartImage } from '../components/SmartImage'

function CodeBlock({ language, value }: { language: string; value: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const html = useMemo(() => {
    if (!language) return null
    try {
      if (hljs.getLanguage(language)) {
        return hljs.highlight(value, { language, ignoreIllegals: true }).value
      }
    } catch {
      // fall through to plain text
    }
    return null
  }, [language, value])

  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="code-block">
      <div className="code-block-head">
        <span>{language || 'text'}</span>
        <button type="button" onClick={copy} className="icon-button tiny" title="复制代码">
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      </div>
      <pre>
        {html ? (
          <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code>{value}</code>
        )}
      </pre>
    </div>
  )
}

export const Markdown = memo(function Markdown({
  text,
  basePath
}: {
  text: string
  /** 消息所属会话的工作目录，用来解析相对路径的图片 */
  basePath?: string
}): React.JSX.Element {
  const [preview, setPreview] = useState<string | null>(null)
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // react-markdown 默认只放行 http(s)/mailto 等协议，Windows 路径
        // `E:/pics/a.png` 会被它当成 `e:` 协议整段清空。这里保留原文，
        // 由 img / a 组件自己决定能加载什么。
        urlTransform={(url) => url}
        components={{
          a({ href, children }) {
            return (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault()
                  if (href && /^https?:\/\//u.test(href)) void window.piStudio.app.openExternal(href)
                }}
              >
                {children}
              </a>
            )
          },
          img({ src, alt, title }) {
            const resolved = resolveImageSrc(typeof src === 'string' ? src : undefined, basePath)
            if (!resolved) return <span className="md-image-fallback">[图片{alt ? `：${alt}` : ''}]</span>
            return (
              <SmartImage
                className="md-image"
                src={resolved}
                alt={alt ?? ''}
                title={title || '点击放大'}
                onClick={() => setPreview(resolved)}
              />
            )
          },
          pre({ children }) {
            return <>{children}</>
          },
          code({ className, children }) {
            const raw = String(children ?? '').replace(/\n$/u, '')
            const match = /language-([\w-]+)/u.exec(className ?? '')
            const isInline = !match && !raw.includes('\n')
            if (isInline) return <code className="inline-code">{raw}</code>
            return <CodeBlock language={match?.[1] ?? ''} value={raw} />
          }
        }}
      >
        {normalizeMarkdownImagePaths(text)}
      </ReactMarkdown>
      <ImageLightbox src={preview} onClose={() => setPreview(null)} />
    </div>
  )
})
