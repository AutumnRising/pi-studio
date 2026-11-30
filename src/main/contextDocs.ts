import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, parse, resolve } from 'node:path'
import type { ContextDocInfo, ContextDocsSnapshot, ContextSaveRequest } from '@shared/types'
import { pathKey, piAgentDir } from './paths'

const AGENTS_CANDIDATES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD'] as const

function findAgentsFile(dir: string): string | undefined {
  for (const name of AGENTS_CANDIDATES) {
    const file = join(dir, name)
    try {
      if (existsSync(file) && statSync(file).isFile()) return file
    } catch {
      // ignore unreadable candidates
    }
  }
  return undefined
}

async function describeDoc(
  kind: ContextDocInfo['kind'],
  path: string,
  scope: ContextDocInfo['scope'],
  options: { editable: boolean; active: boolean }
): Promise<ContextDocInfo> {
  let content = ''
  let bytes = 0
  let updatedAt: number | undefined
  const exists = existsSync(path)
  if (exists) {
    try {
      const info = await stat(path)
      bytes = info.size
      updatedAt = info.mtimeMs
      content = await readFile(path, 'utf8')
    } catch {
      content = ''
    }
  }
  return {
    id: `${kind}:${scope}:${pathKey(path)}`,
    kind,
    label: basename(path),
    path,
    scope,
    exists,
    editable: options.editable,
    active: options.active,
    content,
    bytes,
    updatedAt
  }
}

/**
 * 列出会被 pi 自动注入上下文的文档：
 * - SYSTEM.md / APPEND_SYSTEM.md：用户级与项目级各一份，项目级优先
 * - AGENTS.md / AGENTS.override.md：用户级 + 从项目根到 cwd 的祖先链
 * 上级目录的 AGENTS.md 只读，避免误改项目外的文件。
 */
export async function listContextDocs(projectPath?: string): Promise<ContextDocsSnapshot> {
  const agentDir = piAgentDir()
  const project = projectPath ? resolve(projectPath) : undefined
  const globalSystem = join(agentDir, 'SYSTEM.md')
  const globalAppend = join(agentDir, 'APPEND_SYSTEM.md')
  const projectSystem = project ? join(project, '.pi', 'SYSTEM.md') : undefined
  const projectAppend = project ? join(project, '.pi', 'APPEND_SYSTEM.md') : undefined

  const projectSystemExists = Boolean(projectSystem && existsSync(projectSystem))
  const projectAppendExists = Boolean(projectAppend && existsSync(projectAppend))

  const docs: ContextDocInfo[] = []
  docs.push(
    await describeDoc('system', globalSystem, 'user', {
      editable: true,
      active: !projectSystemExists && existsSync(globalSystem)
    })
  )
  docs.push(
    await describeDoc('append', globalAppend, 'user', {
      editable: true,
      active: !projectAppendExists && existsSync(globalAppend)
    })
  )
  if (project && projectSystem && projectAppend) {
    docs.push(await describeDoc('system', projectSystem, 'project', { editable: true, active: projectSystemExists }))
    docs.push(await describeDoc('append', projectAppend, 'project', { editable: true, active: projectAppendExists }))
  }

  const globalAgents = findAgentsFile(agentDir) ?? join(agentDir, 'AGENTS.md')
  docs.push(
    await describeDoc('agents', globalAgents, 'user', {
      editable: true,
      active: existsSync(globalAgents)
    })
  )

  if (project) {
    const found: { path: string; dir: string }[] = []
    let current = project
    const root = parse(current).root
    for (;;) {
      const candidate = findAgentsFile(current)
      if (candidate) found.push({ path: candidate, dir: current })
      if (current === root) break
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
    found.reverse() // pi 从仓库根到 cwd 依次注入
    const seen = new Set<string>([pathKey(globalAgents)])
    for (const item of found) {
      const key = pathKey(item.path)
      if (seen.has(key)) continue
      seen.add(key)
      const isProjectRoot = pathKey(item.dir) === pathKey(project)
      docs.push(
        await describeDoc('agents', item.path, isProjectRoot ? 'project' : 'ancestor', {
          editable: isProjectRoot,
          active: true
        })
      )
    }
    if (!found.some((item) => pathKey(item.dir) === pathKey(project))) {
      docs.push(
        await describeDoc('agents', join(project, 'AGENTS.md'), 'project', {
          editable: true,
          active: false
        })
      )
    }
  }

  return { docs, agentDir, projectPath: project }
}

/** 只允许写入这些确切的文件，避免把“保存文档”做成任意路径写文件 */
function allowedWritePaths(projectPath?: string): string[] {
  const agentDir = piAgentDir()
  const allowed = [
    join(agentDir, 'SYSTEM.md'),
    join(agentDir, 'APPEND_SYSTEM.md'),
    join(agentDir, 'AGENTS.md'),
    join(agentDir, 'AGENTS.override.md'),
    join(agentDir, 'CLAUDE.md'),
    join(agentDir, 'CLAUDE.MD')
  ]
  if (projectPath) {
    const project = resolve(projectPath)
    allowed.push(
      join(project, '.pi', 'SYSTEM.md'),
      join(project, '.pi', 'APPEND_SYSTEM.md'),
      join(project, 'AGENTS.md'),
      join(project, 'AGENTS.override.md'),
      join(project, 'CLAUDE.md'),
      join(project, 'CLAUDE.MD')
    )
  }
  return allowed
}

export async function saveContextDoc(request: ContextSaveRequest): Promise<ContextDocsSnapshot> {
  const target = resolve(request.path)
  const allowed = new Set(allowedWritePaths(request.projectPath).map((item) => pathKey(item)))
  if (!allowed.has(pathKey(target))) {
    throw new Error('该文件不在可编辑的提示词文件列表中')
  }
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, request.content, 'utf8')
  return listContextDocs(request.projectPath)
}
