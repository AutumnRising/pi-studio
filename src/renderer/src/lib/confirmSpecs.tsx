import type { ReactNode } from 'react'
import { Archive, Trash2 } from 'lucide-react'
import type { ConfirmDetail } from '../components/ConfirmDialog'
import type { CapabilityKind, Project, SessionSummary } from '@shared/types'

export interface ConfirmSpec {
  title: string
  description: ReactNode
  details?: ConfirmDetail[]
  note?: ReactNode
  confirmLabel: string
  confirmIcon?: ReactNode
  tone?: 'danger' | 'default'
}

/**
 * 删除单个会话：一次性确认（不需要第二次确认）。
 * 侧栏与会话历史页共用同一份文案与版式。
 */
export function sessionConfirm(session: SessionSummary): ConfirmSpec {
  return {
    title: `删除会话「${session.title || '未命名会话'}」？`,
    description: '该会话的记录文件会移入系统回收站，删除后无法在 Pi Studio 中继续这段对话。',
    details: [
      { label: '工作区', value: session.cwd },
      { label: '记录', value: session.file },
      { label: '消息', value: `${session.messageCount} 条` }
    ],
    note: '所属项目文件夹与其它会话不受影响。',
    confirmLabel: '删除会话',
    confirmIcon: <Trash2 size={12} />,
    tone: 'danger'
  }
}

/** 删除项目（含项目文件夹与全部会话）：两步确认，第一步为说明，第二步才执行。 */
export function projectConfirm(project: Project, count: number, step: 1 | 2): ConfirmSpec {
  if (step === 1) {
    return {
      title: `删除项目「${project.name}」？`,
      description: '将一并删除项目文件夹与该项目下的全部会话记录，并移入系统回收站。',
      details: [
        { label: '项目文件夹', value: project.path },
        { label: '会话记录', value: `${count} 个` }
      ],
      note: '删除后无法在 Pi Studio 中恢复；归档的项目也可以在这里删除。',
      confirmLabel: '继续',
      tone: 'default'
    }
  }
  return {
    title: '二次确认：删除项目',
    description: `真的要删除「${project.name}」吗？`,
    details: [
      { label: '项目文件夹', value: project.path },
      { label: '会话记录', value: `${count} 个` }
    ],
    note: '项目文件夹与全部会话记录都会移入系统回收站。',
    confirmLabel: '删除项目',
    confirmIcon: <Trash2 size={12} />,
    tone: 'danger'
  }
}

/** 归档项目：只从列表移出，不删除任何文件或会话。 */
export function archiveConfirm(project: Project, count: number): ConfirmSpec {
  return {
    title: `归档项目「${project.name}」？`,
    description: '归档后会从「项目与对话」中移出，可在列表底部的「已归档」中恢复。',
    details: [
      { label: '项目文件夹', value: project.path },
      { label: '会话记录', value: `${count} 个（保留）` }
    ],
    note: '不会删除项目文件夹，也不会删除会话记录。',
    confirmLabel: '归档项目',
    confirmIcon: <Archive size={12} />,
    tone: 'default'
  }
}

/** 删除单个能力（技能 / 插件 / MCP 服务）：一次确认。 */
export function capabilityConfirm(
  kind: CapabilityKind,
  name: string,
  scope: 'user' | 'project',
  location: string
): ConfirmSpec {
  const scopeLabel = scope === 'project' ? '项目级' : '用户级'
  if (kind === 'skill') {
    return {
      title: `删除技能「${name}」？`,
      description: '该技能的整个目录会移入系统回收站，删除后 pi 将无法再加载它。',
      details: [
        { label: '类型', value: scopeLabel },
        { label: '目录', value: location }
      ],
      note: '只删除这一个技能；已打开的对话需要重新加载后才会更新技能列表。',
      confirmLabel: '删除技能',
      confirmIcon: <Trash2 size={12} />,
      tone: 'danger'
    }
  }
  if (kind === 'plugin') {
    return {
      title: `删除插件「${name}」？`,
      description: '该插件文件或整个插件目录会移入系统回收站，pi 将不再加载它。',
      details: [
        { label: '类型', value: scopeLabel },
        { label: '位置', value: location }
      ],
      note: '只删除这一个插件；已打开的对话需要重新加载后才会卸载。',
      confirmLabel: '删除插件',
      confirmIcon: <Trash2 size={12} />,
      tone: 'danger'
    }
  }
  return {
    title: `删除 MCP 服务「${name}」？`,
    description: '将从配置文件中移除该服务的条目，不会删除任何本地文件。',
    details: [
      { label: '作用域', value: scopeLabel },
      { label: '配置', value: location }
    ],
    note: '删除后需要重新编辑 mcp.json 才能把服务加回来。',
    confirmLabel: '删除服务',
    confirmIcon: <Trash2 size={12} />,
    tone: 'danger'
  }
}
