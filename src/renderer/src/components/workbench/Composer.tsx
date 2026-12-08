import { useEffect, useMemo, useRef, useState } from 'react'
import { THINKING_LABEL } from '../../lib/thinking'
import {
  AtSign,
  Brain,
  ChevronDown,
  Cpu,
  Gauge,
  Lock,
  Loader2,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Slash,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import type { DraftImage, Pane } from '../../lib/view-types'
import type { ModelInfo, SkillInfo } from '@shared/types'
import type { CommandSpec } from '../../lib/commands'
import { commandSections, flattenSections, recordCommandUse } from '../../lib/commands'
import { useApp } from '../../store/useApp'
import { cn, formatTokens } from '../../lib/utils'
import { CommandMenu } from './CommandMenu'
import { ModelHealthChip } from './ModelHealthChip'


/** 输入框尾部的 `/命令` 片段（含前导空白） */
const SLASH_TOKEN = /(^|\s)\/([^\s/]*)$/u
/** 输入框尾部的 `@技能` 片段（含前导空白） */
const AT_TOKEN = /(^|\s)@([^\s@]*)$/u

export function Composer({ pane }: { pane: Pane }): React.JSX.Element {
  const setDraft = useApp((s) => s.setDraft)
  const setDraftImages = useApp((s) => s.setDraftImages)
  const sendPrompt = useApp((s) => s.sendPrompt)
  const interruptAndSend = useApp((s) => s.interruptAndSend)
  const stopPane = useApp((s) => s.stopPane)
  const setModel = useApp((s) => s.setPaneModel)
  const setThinking = useApp((s) => s.setPaneThinking)
  const compactPane = useApp((s) => s.compactPane)
  const reloadPane = useApp((s) => s.reloadPane)
  const newChat = useApp((s) => s.newChat)
  const navigate = useApp((s) => s.navigate)
  const setShortcutsOpen = useApp((s) => s.setShortcutsOpen)
  const settings = useApp((s) => s.settings)
  const providers = useApp((s) => s.providers)
  const skills = useApp((s) => s.skills)
  const toast = useApp((s) => s.toast)
  const toggleRight = useApp((s) => s.toggleRightPanel)

  const [modelOpen, setModelOpen] = useState(false)
  const [thinkOpen, setThinkOpen] = useState(false)
  const [skillOpen, setSkillOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [skillQuery, setSkillQuery] = useState('')
  const [commandQuery, setCommandQuery] = useState('')
  const [skillIndex, setSkillIndex] = useState(0)
  const [commandIndex, setCommandIndex] = useState(0)
  const [skillFocus, setSkillFocus] = useState(false)
  const [commandFocus, setCommandFocus] = useState(false)
  const [query, setQuery] = useState('')
  const [enhancing, setEnhancing] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)

  const allModels = useMemo(() => {
    const map = new Map<string, ModelInfo>()
    for (const model of pane.models) map.set(model.key, model)
    for (const provider of providers) for (const model of provider.models) map.set(model.key, model)
    return [...map.values()]
  }, [pane.models, providers])

  const currentModel = pane.model
  /**
   * pi 对 reasoning 模型默认只给 off…high；xhigh / max 必须模型自己配了
   * thinkingLevelMap 才进入列表。已经显式标过（哪怕是 null = 探测出不支持）就不再提示，
   * 只有「压根没配」才提示去补。
   */
  const hiddenLevels = currentModel?.reasoning
    ? (['xhigh', 'max'] as const).filter((level) => {
        const map = currentModel.thinkingLevelMap
        if (map && Object.prototype.hasOwnProperty.call(map, level)) return false
        return !pane.thinkingLevels.includes(level)
      })
    : []
  /** 当前模型所属 provider（含本地服务配置时才显示连接状态） */
  const modelProvider = useMemo(
    () => providers.find((provider) => provider.id === currentModel?.provider),
    [providers, currentModel?.provider]
  )
  const contextPercent = pane.stats?.contextUsage?.percent ?? 0
  const streaming = pane.streaming || pane.status === 'thinking'
  // 有 bash 在跑时，steer 会一直等到这条命令结束才投递；此时发送要先打断它
  const runningBash = useMemo(
    () => Object.values(pane.tools).some((tool) => tool.status === 'running' && tool.name === 'bash'),
    [pane.tools]
  )

  const availableSkills = useMemo(() => skills.filter((skill) => skill.enabled), [skills])
  const disabledSkillCount = skills.length - availableSkills.length

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase()
    if (!q) return availableSkills
    return availableSkills.filter((skill) =>
      `${skill.name} ${skill.description}`.toLowerCase().includes(q)
    )
  }, [availableSkills, skillQuery])

  const sections = useMemo(() => commandSections(commandQuery), [commandQuery])
  const flatCommands = useMemo(() => flattenSections(sections), [sections])

  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = '0px'
    ta.style.height = `${Math.min(190, Math.max(42, ta.scrollHeight))}px`
  }, [pane.draft])

  useEffect(() => {
    setSkillIndex(0)
  }, [skillQuery])

  useEffect(() => {
    setCommandIndex(0)
  }, [commandQuery])

  const closePickers = (): void => {
    setSkillOpen(false)
    setCommandOpen(false)
    setSkillFocus(false)
    setCommandFocus(false)
  }

  /** Esc 取消：关闭浮层，并清掉输入框里残留的 `@` / `/` 触发片段 */
  const cancelPickers = (): void => {
    const ta = taRef.current
    const current = pane.draft
    const caret = ta?.selectionStart ?? current.length
    const before = current.slice(0, caret)
    const after = current.slice(caret)
    const match = AT_TOKEN.exec(before) ?? SLASH_TOKEN.exec(before)
    if (match) {
      const start = match.index + (match[1]?.length ?? 0)
      setDraft(pane.id, before.slice(0, start) + after)
      if (ta) {
        const pos = start
        requestAnimationFrame(() => ta.setSelectionRange(pos, pos))
      }
    }
    closePickers()
  }

  const insert = (text: string): void => {
    const ta = taRef.current
    const current = pane.draft
    if (!ta) {
      setDraft(pane.id, current + text)
      return
    }
    const start = ta.selectionStart ?? current.length
    const end = ta.selectionEnd ?? current.length
    const next = current.slice(0, start) + text + current.slice(end)
    setDraft(pane.id, next)
    requestAnimationFrame(() => {
      ta.focus()
      const pos = start + text.length
      ta.setSelectionRange(pos, pos)
    })
  }

  /** 用当前模型把草稿改写成更具体、可执行的提示词 */
  const enhanceDraft = async (): Promise<void> => {
    const original = pane.draft
    if (!original.trim()) {
      toast('info', '先写下草稿，再用增强提示词')
      return
    }
    setEnhancing(true)
    try {
      const result = await window.piStudio.prompt.enhance({
        text: original,
        model: currentModel?.key,
        cwd: pane.projectPath
      })
      const enhanced = result.text?.trim() ?? ''
      if (!result.ok || !enhanced) {
        toast('error', result.error || '增强失败，请稍后再试')
        return
      }
      // 增强期间用户可能继续编辑，避免覆盖新内容
      const live = useApp.getState().panes.find((item) => item.id === pane.id)
      if (live && live.draft !== original) {
        toast('info', '草稿已改动，本次增强结果未覆盖')
        return
      }
      setDraft(pane.id, enhanced)
      toast('success', '提示词已增强')
      requestAnimationFrame(() => {
        const ta = taRef.current
        if (!ta) return
        ta.focus()
        ta.setSelectionRange(enhanced.length, enhanced.length)
      })
    } catch (error) {
      toast('error', error instanceof Error ? error.message : '增强失败')
    } finally {
      setEnhancing(false)
    }
  }

  /** 去掉输入框尾部正在输入的 `/xxx`，返回插入位置 */
  const stripCommandToken = (): void => {
    const ta = taRef.current
    const current = pane.draft
    const caret = ta?.selectionStart ?? current.length
    const before = current.slice(0, caret)
    const after = current.slice(caret)
    const match = SLASH_TOKEN.exec(before)
    if (!match) return
    const start = match.index + (match[1]?.length ?? 0)
    setDraft(pane.id, before.slice(0, start) + after)
    if (ta) {
      const pos = start
      requestAnimationFrame(() => ta.setSelectionRange(pos, pos))
    }
  }

  const pickSkill = (skill: SkillInfo): void => {
    const text = `/skill:${skill.name} `
    const ta = taRef.current
    const current = pane.draft
    const caret = ta?.selectionStart ?? current.length
    const before = current.slice(0, caret)
    const after = current.slice(caret)
    const match = AT_TOKEN.exec(before)
    const start = match ? match.index + (match[1]?.length ?? 0) : caret
    setDraft(pane.id, before.slice(0, start) + text + after)
    setSkillOpen(false)
    setCommandOpen(false)
    setSkillQuery('')
    setSkillFocus(false)
    setCommandFocus(false)
    requestAnimationFrame(() => {
      ta?.focus()
      const pos = start + text.length
      ta?.setSelectionRange(pos, pos)
    })
  }

  const runCommand = (command: CommandSpec): void => {
    recordCommandUse(command.name)
    setCommandOpen(false)
    setCommandQuery('')
    setCommandFocus(false)
    setSkillFocus(false)
    stripCommandToken()
    switch (command.name) {
      case 'compact':
        void compactPane(pane.id)
        break
      case 'reload':
        if (streaming) toast('warning', '回复生成中，请先停止再重新加载对话')
        else void reloadPane(pane.id)
        break
      case 'new':
        void newChat(pane.projectPath)
        break
      case 'model':
        setThinkOpen(false)
        setModelOpen(true)
        break
      case 'thinking':
        setModelOpen(false)
        setThinkOpen(true)
        break
      case 'session':
        toggleRight(true, 'context')
        break
      case 'copy': {
        const last = [...pane.messages].reverse().find((message) => message.role === 'assistant' && message.text.trim())
        if (!last) {
          toast('info', '还没有可复制的助手回复')
          break
        }
        void navigator.clipboard
          .writeText(last.text)
          .then(() => toast('success', '已复制最后一条回复'))
          .catch(() => toast('error', '复制失败，请检查剪贴板权限'))
        break
      }
      case 'clear':
        setDraft(pane.id, '')
        break
      case 'stop':
        if (streaming) void stopPane(pane.id)
        else toast('info', '当前没有进行中的回复')
        break
      case 'history':
        navigate('history')
        break
      case 'capabilities':
        navigate('capabilities')
        break
      case 'context':
        navigate('context')
        break
      case 'shortcuts':
        setShortcutsOpen(true)
        break
      default:
        insert(`/${command.name} `)
    }
  }

  const submit = (): void => {
    // 浮层打开时，发送按钮等价于「确认当前高亮项」，避免把未完成的 / 或 @ 片段发给模型
    if (commandOpen) {
      if (flatCommands.length) runCommand(flatCommands[Math.min(commandIndex, flatCommands.length - 1)])
      return
    }
    if (skillOpen) {
      if (filteredSkills.length) pickSkill(filteredSkills[Math.min(skillIndex, filteredSkills.length - 1)])
      return
    }
    if (!canSend) return
    // 命令卡住时，普通 steer 要等它跑完才送到模型，这里用「打断 + 插话」保证立刻生效
    if (streaming && runningBash) void interruptAndSend(pane.id, pane.draft)
    else void sendPrompt(pane.id, pane.draft)
    closePickers()
  }

  /** 处理技能 / 命令浮层的键盘操作；返回 true 表示已消费该按键 */
  const pickerKey = (event: React.KeyboardEvent): boolean => {
    if (event.key === 'Escape' && (skillOpen || commandOpen)) {
      cancelPickers()
      return true
    }
    if (skillOpen) {
      const list = filteredSkills
      if (list.length) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setSkillIndex((index) => (index + 1) % list.length)
          return true
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setSkillIndex((index) => (index - 1 + list.length) % list.length)
          return true
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          pickSkill(list[Math.min(skillIndex, list.length - 1)])
          return true
        }
      }
      // 面板打开时即使没有候选，也不要把正在输入的 @ 片段当成消息发送
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        return true
      }
    }
    if (commandOpen) {
      const list = flatCommands
      if (list.length) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setCommandIndex((index) => (index + 1) % list.length)
          return true
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setCommandIndex((index) => (index - 1 + list.length) % list.length)
          return true
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          runCommand(list[Math.min(commandIndex, list.length - 1)])
          return true
        }
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        return true
      }
    }
    return false
  }

  /*
   * 图片附件：粘贴、从资源管理器拖进来，两者走同一个入口。
   * 上限与手机端一致（最多 4 张、单张 8MB、总共 16MB）——模型侧本来就有上限，
   * 超限只会被丢弃或拒收，不如这里就挡住并说清楚。
   */
  const MAX_IMAGES = 4
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024
  const MAX_TOTAL_BYTES = 16 * 1024 * 1024
  const ALLOWED_IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
  const pendingImages = pane.pendingImages
  const canSend = Boolean(pane.draft.trim()) || pendingImages.length > 0

  const readImage = (file: File): Promise<DraftImage | null> =>
    new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => {
        const text = String(reader.result || '')
        const comma = text.indexOf(',')
        // readAsDataURL 给的是 data:image/png;base64,xxx，pi 只要逗号后面那段
        resolve({
          id: crypto.randomUUID(),
          name: file.name || '粘贴的图片',
          mimeType: file.type,
          data: comma >= 0 ? text.slice(comma + 1) : '',
          bytes: file.size
        })
      }
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(file)
    })

  const addImages = async (files: File[]): Promise<void> => {
    const accepted: File[] = []
    let total = pendingImages.reduce((sum, image) => sum + image.bytes, 0)
    for (const file of files) {
      if (!ALLOWED_IMAGES.includes(file.type)) {
        toast('warning', `还不支持 ${file.type || '这种格式'}，可以发 PNG / JPG / WebP / GIF`)
        continue
      }
      if (file.size > MAX_IMAGE_BYTES) {
        toast('warning', `这张图 ${(file.size / 1048576).toFixed(1)} MB，单张最多 8 MB`)
        continue
      }
      if (pendingImages.length + accepted.length >= MAX_IMAGES) {
        toast('warning', `一条消息最多 ${MAX_IMAGES} 张图`)
        break
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        toast('warning', '一条消息的图片总共不超过 16 MB')
        break
      }
      total += file.size
      accepted.push(file)
    }
    if (!accepted.length) return
    const read = await Promise.all(accepted.map(readImage))
    const images = read.filter((image): image is DraftImage => image !== null && image.data.length > 0)
    if (!images.length) {
      toast('error', '读不到这张图')
      return
    }
    setDraftImages(pane.id, [...pendingImages, ...images])
  }

  /** 只接图片：没有图片时一行都不挡，文字粘贴交给浏览器自己 */
  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const files: File[] = []
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      const file = item.getAsFile()
      if (file) files.push(file)
    }
    if (!files.length) return
    event.preventDefault()
    void addImages(files)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (pickerKey(event)) return
    if (event.key === 'Escape') {
      setModelOpen(false)
      setThinkOpen(false)
      closePickers()
      return
    }
    if (event.key === 'Enter') {
      const wantsSend = settings.sendKey === 'enter' ? !event.shiftKey : event.ctrlKey || event.metaKey
      if (wantsSend) {
        event.preventDefault()
        submit()
      }
    }
  }

  const onChange = (value: string): void => {
    setDraft(pane.id, value)
    const ta = taRef.current
    const caret = ta?.selectionStart ?? value.length
    const before = value.slice(0, caret)
    const at = AT_TOKEN.exec(before)
    if (at) {
      setSkillQuery(at[2] ?? '')
      setSkillOpen(true)
      setCommandOpen(false)
      setSkillFocus(false)
      setCommandFocus(false)
      return
    }
    const slash = SLASH_TOKEN.exec(before)
    if (slash) {
      setCommandQuery(slash[2] ?? '')
      setCommandOpen(true)
      setSkillOpen(false)
      setSkillFocus(false)
      setCommandFocus(false)
      return
    }
    setSkillOpen(false)
    setCommandOpen(false)
    setCommandFocus(false)
  }

  const filteredModels = allModels.filter((m) => {
    const q = query.toLowerCase()
    return !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q) || m.provider.toLowerCase().includes(q)
  })

  return (
    <div className="composer-region">
      <div className="composer-wrap">
        <div
          className="composer"
          onDragOver={(event) => {
            if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault()
          }}
          onDrop={(event) => {
            const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'))
            if (!files.length) return
            event.preventDefault()
            void addImages(files)
          }}
        >
          {pane.queue.steering.length + pane.queue.followUp.length > 0 && (
            <div className="composer-queue">
              <span className="chip accent">已排队 {pane.queue.steering.length + pane.queue.followUp.length} 条</span>
              <span className="faint">{runningBash ? '命令执行中，插话要等它结束；回车会先打断它' : '当前轮次结束后自动发送'}</span>
            </div>
          )}
          {runningBash && (
            <div className="composer-queue">
              <span className="chip">命令执行中</span>
              <span className="faint">Pi 要等这条命令跑完才会读新消息，回车会先停下这一轮</span>
              <button
                type="button"
                className="text-btn"
                title="不打断，等这条命令结束后再送达"
                onClick={() => {
                  if (!canSend) return
                  void sendPrompt(pane.id, pane.draft)
                  closePickers()
                }}
              >
                只排队
              </button>
            </div>
          )}
          {pendingImages.length > 0 && (
            <div className="composer-images">
              {pendingImages.map((image) => (
                <div className="composer-image" key={image.id} title={`${image.name} · ${(image.bytes / 1024).toFixed(0)} KB`}>
                  <img src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} />
                  <button
                    type="button"
                    aria-label="移除这张图片"
                    onClick={() => setDraftImages(pane.id, pendingImages.filter((item) => item.id !== image.id))}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
              <span className="faint">随下一条消息发送 · 可以直接粘贴或把图片拖进来</span>
            </div>
          )}
          <textarea
            ref={taRef}
            value={pane.draft}
            placeholder={
              runningBash
                ? '命令执行中 · 回车先停下这一轮，再把消息交给 Pi…'
                : streaming
                  ? '输入消息，作为插话发送给 Pi…'
                  : '输入消息…  @ 调用技能，/ 调用指令，图片直接粘贴'
            }
            onChange={(event) => onChange(event.target.value)}
            onPaste={onPaste}
            onKeyDown={onKeyDown}
            spellCheck={false}
          />
          <div className="composer-bar">
            <button
              className="composer-chip"
              title="插入项目文件路径"
              onClick={async () => {
                const picked = await window.piStudio.app.pickFiles('选择要引用的文件')
                if (picked.length) insert(picked.map((p) => `\`${p}\``).join(' ') + ' ')
              }}
            >
              <Paperclip size={13} />
            </button>
            <button
              className={cn('composer-chip', skillOpen && 'active')}
              title="调用技能（插入 /skill:名称）"
              onClick={() => {
                setCommandOpen(false)
                setCommandFocus(false)
                setSkillQuery('')
                setSkillFocus(true)
                setSkillOpen((value) => !value)
              }}
            >
              <AtSign size={13} />
            </button>
            <button
              className={cn('composer-chip', commandOpen && 'active')}
              title="命令面板：常用命令与近期命令"
              onClick={() => {
                setSkillOpen(false)
                setSkillFocus(false)
                setModelOpen(false)
                setThinkOpen(false)
                setCommandQuery('')
                setCommandFocus(true)
                setCommandOpen((value) => !value)
              }}
            >
              <Slash size={13} />
            </button>
            <button
              className="composer-chip"
              title={streaming ? '回复生成中，停止后可重新加载对话' : '重新加载对话：重启 pi 会话并重载技能、插件与 MCP'}
              disabled={pane.status === 'starting' || streaming}
              onClick={() => void reloadPane(pane.id)}
            >
              <RefreshCw size={12} className={cn(pane.status === 'starting' && 'spin')} />
            </button>
            <button
              className="composer-chip mode"
              title="pi 在项目目录内直接执行工具；权限与审批由 pi 配置与扩展决定"
              onClick={() => toast('info', '当前由 pi 自身管理工具权限；可在 ~/.pi/agent/settings.json 中调整项目信任策略')}
            >
              <Lock size={12} />
              自动执行
              <ChevronDown size={10} />
            </button>
            <span className="spacer" />
            <button
              className="composer-chip"
              title="上下文占用"
              onClick={() => toggleRight(true, 'context')}
            >
              <Gauge size={12} />
              {Math.round(contextPercent)}%
            </button>
            <button
              className={cn('composer-chip enhance', enhancing && 'enhancing')}
              aria-label="增强提示词"
              title={
                enhancing
                  ? '正在增强提示词…'
                  : `增强提示词：用 ${currentModel?.name || currentModel?.id || '当前模型'} 把草稿改写得更具体、可执行`
              }
              disabled={enhancing || pane.status === 'starting'}
              onClick={() => void enhanceDraft()}
            >
              {enhancing ? <Loader2 size={12} className="spin" /> : <Sparkles size={13} />}
            </button>
            <ModelHealthChip
              provider={modelProvider}
              modelLabel={currentModel?.name || currentModel?.id || '当前模型'}
            />
            <button
              className="composer-chip"
              title="切换模型"
              onClick={() => {
                setQuery('')
                setModelOpen((v) => !v)
                setThinkOpen(false)
              }}
            >
              {currentModel?.name || currentModel?.id || '选择模型'}
              <ChevronDown size={10} />
            </button>
            <button
              className="composer-chip"
              title="思考等级"
              onClick={() => {
                setThinkOpen((v) => !v)
                setModelOpen(false)
              }}
            >
              <Brain size={12} />
              {THINKING_LABEL[pane.thinkingLevel ?? 'off'] ?? pane.thinkingLevel ?? 'off'}
            </button>
            {streaming && (
              <button className="send-btn stop" title="停止生成" onClick={() => void stopPane(pane.id)}>
                <Square size={11} fill="currentColor" />
              </button>
            )}
            <button
              className="send-btn"
              title={runningBash ? '停下当前这一轮并发送' : streaming ? '发送插话' : '发送'}
              onClick={submit}
              disabled={!canSend}
            >
              <Send size={14} />
            </button>
          </div>
        </div>

        {modelOpen && (
          <div className="popover" style={{ right: 44 }}>
            <div className="popover-search">
              <Search size={12} />
              <input autoFocus placeholder="搜索模型或供应商…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <div className="popover-head">可用模型 · {filteredModels.length}</div>
            {filteredModels.slice(0, 60).map((model) => (
              <button
                key={model.key}
                className={cn('popover-item', model.key === currentModel?.key && 'selected')}
                onClick={() => {
                  setModelOpen(false)
                  void setModel(pane.id, model.key)
                }}
              >
                <span
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 6,
                    display: 'grid',
                    placeItems: 'center',
                    background: 'var(--surface-2)',
                    fontSize: 9,
                    fontWeight: 700,
                    color: 'var(--text-3)'
                  }}
                >
                  {(model.provider || '?').slice(0, 2).toUpperCase()}
                </span>
                <span className="ellipsis" style={{ maxWidth: 190 }}>{model.name || model.id}</span>
                <span className="pi-meta">
                  {model.provider}
                  {model.contextWindow ? ` · ${formatTokens(model.contextWindow)}` : ''}
                </span>
              </button>
            ))}
            {filteredModels.length === 0 && <div className="popover-head">没有匹配的模型</div>}
          </div>
        )}

        {thinkOpen && (
          <div className="popover" style={{ right: 120, minWidth: 170 }}>
            <div className="popover-head">思考等级</div>
            {pane.thinkingLevels.map((level) => (
              <button
                key={level}
                className={cn('popover-item', level === pane.thinkingLevel && 'selected')}
                onClick={() => {
                  setThinkOpen(false)
                  void setThinking(pane.id, level)
                }}
              >
                {THINKING_LABEL[level] ?? level}
                <span className="pi-meta">{level}</span>
              </button>
            ))}
            {hiddenLevels.length > 0 && (
              <div className="popover-note">
                该模型没有配置 {hiddenLevels.join(' / ')} 档。到「模型配置」编辑这个模型，点「自动探测」让它逐档试一次，
                端点接受的档位会自动出现——不用自己猜服务端认什么。
              </div>
            )}
          </div>
        )}

        {skillOpen && (
          <div className="popover left skill-menu" style={{ width: 344, left: 0 }}>
            <div className="popover-search">
              <Search size={12} />
              <input
                autoFocus={skillFocus}
                placeholder="搜索技能…"
                value={skillQuery}
                onChange={(event) => setSkillQuery(event.target.value)}
                onKeyDown={(event) => void pickerKey(event)}
              />
              <AtSign size={11} />
            </div>
            <div className="popover-head">
              技能 · {filteredSkills.length}
              {disabledSkillCount > 0 ? ` · ${disabledSkillCount} 个已停用` : ''}
            </div>
            {filteredSkills.slice(0, 40).map((skill, index) => (
              <button
                key={skill.path}
                className={cn('popover-item', index === skillIndex && 'selected')}
                onMouseEnter={() => setSkillIndex(index)}
                onClick={() => pickSkill(skill)}
              >
                <Sparkles size={13} />
                <span className="ellipsis command-name">/{`skill:${skill.name}`}</span>
                <span className="pi-meta">{skill.scope === 'user' ? '用户' : '项目'}</span>
              </button>
            ))}
            {filteredSkills.length === 0 && (
              <div className="menu-empty">
                <p>{availableSkills.length === 0 ? '还没有启用的技能。' : '没有匹配的技能。'}</p>
                <button
                  className="btn outline sm"
                  onClick={() => {
                    closePickers()
                    navigate('capabilities')
                  }}
                >
                  <Cpu size={11} /> 去能力中心
                </button>
              </div>
            )}
            <div className="command-menu-foot">
              <span className="command-desc">选中后插入 /skill:名称，发送时由 pi 展开</span>
              <span className="command-keys">↑↓ · Enter</span>
            </div>
          </div>
        )}

        {commandOpen && (
          <CommandMenu
            sections={sections}
            query={commandQuery}
            activeIndex={commandIndex}
            onPick={runCommand}
            onHighlight={setCommandIndex}
            emptyHint={commandQuery.trim().startsWith('skill:') ? '技能请用 @ 选择（@ 调用技能）' : undefined}
            search={{
              autoFocus: commandFocus,
              onChange: setCommandQuery,
              onKeyDown: (event) => void pickerKey(event)
            }}
          />
        )}
      </div>
      <div className="composer-note">
        {settings.sendKey === 'enter' ? 'Enter 发送 · Shift+Enter 换行' : 'Ctrl+Enter 发送 · Enter 换行'} · @ 调用技能 · / 调用指令
      </div>
    </div>
  )
}
