import { useState } from 'react'
import { Bot, MessageSquarePlus, Sparkles, Wrench, X } from 'lucide-react'
import { useApp } from '../store/useApp'
import { cn } from '../lib/utils'

/**
 * Agent Hub：把常用角色沉淀成「一键开新会话」的入口。
 * 每个角色对应一段开场提示词，会话仍由 pi 本体驱动，不额外引入编排器。
 */
interface Role {
  id: string
  name: string
  tag: string
  desc: string
  prompt: string
  tools: string[]
}

const ROLES: Role[] = [
  {
    id: 'maintainer',
    name: '项目维护者',
    tag: '通用',
    desc: '适合日常改动：读代码、改代码、跑测试、写提交说明。默认从项目结构与 git 状态入手。',
    prompt: '先阅读当前项目的结构与关键文件，总结它做什么、如何运行；然后等待我的具体改动需求。',
    tools: ['read', 'edit', 'write', 'bash', 'grep', 'find']
  },
  {
    id: 'reviewer',
    name: '代码审查员',
    tag: '质量',
    desc: '聚焦 diff 与风险点：正确性、边界条件、并发与资源、可读性，输出可执行的修改建议。',
    prompt: '请审查当前工作区的未提交改动（git diff），按严重程度列出问题，并给出具体修改建议。',
    tools: ['read', 'grep', 'bash']
  },
  {
    id: 'architect',
    name: '架构师',
    tag: '设计',
    desc: '在动手前给出方案：模块边界、数据流、扩展点与取舍，必要时画出结构说明。',
    prompt: '我想先讨论一个改动的设计。请先梳理现有架构与约束，再给出两种可选方案与取舍。',
    tools: ['read', 'grep', 'find']
  },
  {
    id: 'tester',
    name: '测试工程师',
    tag: '验证',
    desc: '补测试、跑测试、定位失败原因，关注可复现的最小用例与回归覆盖。',
    prompt: '请检查项目现有测试与运行方式，找出覆盖缺口，并为最近改动补充测试。',
    tools: ['read', 'edit', 'bash']
  },
  {
    id: 'docs',
    name: '文档撰写者',
    tag: '文档',
    desc: '把实现翻译成文档：README、使用说明、变更记录，保持与代码一致。',
    prompt: '请根据当前代码更新项目文档（README 与使用说明），保证命令、路径与行为描述准确。',
    tools: ['read', 'write', 'find']
  }
]

export function AgentHub(): React.JSX.Element | null {
  const open = useApp((s) => s.agentHubOpen)
  const setOpen = useApp((s) => s.setAgentHubOpen)
  const newChat = useApp((s) => s.newChat)
  const setDraft = useApp((s) => s.setDraft)
  const [selected, setSelected] = useState(ROLES[0].id)

  if (!open) return null
  const role = ROLES.find((item) => item.id === selected) ?? ROLES[0]

  const launch = async (): Promise<void> => {
    const paneId = await newChat(undefined, { title: role.name })
    if (paneId) setDraft(paneId, role.prompt)
    setOpen(false)
  }

  return (
    <div className="overlay center" onMouseDown={() => setOpen(false)}>
      <div className="modal" style={{ width: 860 }} onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <Bot size={16} style={{ color: 'var(--accent)' }} />
          <span className="modal-title">Agent Hub</span>
          <span className="chip chip-done" style={{ marginLeft: 4 }}>
            <Sparkles size={10} /> 角色预设
          </span>
          <span style={{ flex: 1 }} />
          <button className="icon-button tiny" onClick={() => setOpen(false)}>
            <X size={14} />
          </button>
        </div>
        <div className="modal-body">
          <div className="hub-grid">
            <div className="hub-list">
              {ROLES.map((item) => (
                <button
                  key={item.id}
                  className={cn('hub-item', item.id === selected && 'active')}
                  onClick={() => setSelected(item.id)}
                >
                  <span className="hub-dot" />
                  <span className="t">{item.name}</span>
                  <span className="s">{item.tag}</span>
                </button>
              ))}
            </div>
            <div className="hub-detail">
              <div style={{ fontSize: 15, fontWeight: 650, marginBottom: 4 }}>{role.name}</div>
              <p style={{ margin: '0 0 12px', color: 'var(--text-3)', fontSize: 12, lineHeight: 1.7 }}>{role.desc}</p>
              <div className="g-title" style={{ marginBottom: 6 }}>
                开场提示词
              </div>
              <div className="hub-prompt">{role.prompt}</div>
              <div className="g-title" style={{ margin: '14px 0 6px' }}>
                建议启用的工具
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {role.tools.map((tool) => (
                  <span key={tool} className="chip">
                    <Wrench size={10} /> {tool}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn ghost sm" onClick={() => setOpen(false)}>
            取消
          </button>
          <button className="btn primary" onClick={() => void launch()}>
            <MessageSquarePlus size={13} /> 用该角色新建对话
          </button>
        </div>
      </div>
    </div>
  )
}
