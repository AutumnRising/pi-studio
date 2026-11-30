import { memo, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/common'
import { Check, Copy } from 'lucide-react'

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

export const Markdown = memo(function Markdown({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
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
        {text}
      </ReactMarkdown>
    </div>
  )
})
