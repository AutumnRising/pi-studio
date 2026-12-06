import { basename } from 'node:path'
import type { RemotePaneInfo } from '@shared/types'

export interface PaneMeta {
  id: string
  title: string
  projectName: string
  projectPath: string
  status: string
  streaming: boolean
  model?: string
  sessionFile?: string
  updatedAt: number
}

/**
 * 主进程侧的 pane 索引：只记录经 `pi:start` 真正跑起来的对话。
 * 手机端因此只能接管桌面上已经打开的会话，不会凭空创建看不见的进程。
 */
export class PaneRegistry {
  private panes = new Map<string, PaneMeta>()

  add(paneId: string, input: { cwd: string; sessionFile?: string; model?: string; title?: string }): PaneMeta {
    const meta: PaneMeta = {
      id: paneId,
      title: input.title?.trim() || '新对话',
      projectName: basename(input.cwd) || input.cwd,
      projectPath: input.cwd,
      status: 'idle',
      streaming: false,
      model: input.model,
      sessionFile: input.sessionFile,
      updatedAt: Date.now()
    }
    this.panes.set(paneId, meta)
    return meta
  }

  get(paneId: string): PaneMeta | undefined {
    return this.panes.get(paneId)
  }

  patch(paneId: string, patch: Partial<PaneMeta>): PaneMeta | undefined {
    const current = this.panes.get(paneId)
    if (!current) return undefined
    const next = { ...current, ...patch, updatedAt: Date.now() }
    this.panes.set(paneId, next)
    return next
  }

  remove(paneId: string): void {
    this.panes.delete(paneId)
  }

  list(): RemotePaneInfo[] {
    return [...this.panes.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((pane) => ({
        id: pane.id,
        title: pane.title,
        projectName: pane.projectName,
        projectPath: pane.projectPath,
        status: pane.status,
        streaming: pane.streaming,
        model: pane.model,
        sessionFile: pane.sessionFile,
        updatedAt: pane.updatedAt
      }))
  }
}
