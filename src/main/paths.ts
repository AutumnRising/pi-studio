import { app } from 'electron'
import { homedir } from 'node:os'
import { join, resolve, relative, isAbsolute, sep, parse } from 'node:path'

export function userDataDir(): string {
  return app.getPath('userData')
}

/** Pi resolves its agent directory from PI_CODING_AGENT_DIR, defaulting to ~/.pi/agent. */
export function piAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR
    ? resolve(process.env.PI_CODING_AGENT_DIR)
    : join(homedir(), '.pi', 'agent')
}

export function piSessionsDir(): string {
  return process.env.PI_CODING_AGENT_SESSION_DIR
    ? resolve(process.env.PI_CODING_AGENT_SESSION_DIR)
    : join(piAgentDir(), 'sessions')
}

export function piModelsFile(): string {
  return join(piAgentDir(), 'models.json')
}

export function piSettingsFile(): string {
  return join(piAgentDir(), 'settings.json')
}

export function piMcpFile(): string {
  return join(piAgentDir(), 'mcp.json')
}

export function isPathInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel))
}

export function assertInside(child: string, parent: string): void {
  if (!isPathInside(child, parent)) {
    throw new Error('路径不在当前项目内，操作已拒绝')
  }
}

export function projectNameFromPath(path: string): string {
  const parts = resolve(path).split(/[\\/]/u).filter(Boolean)
  return parts[parts.length - 1] || path
}

/**
 * 用于比较的路径键：统一分隔符、去掉末尾斜杠，Windows 下忽略大小写。
 * 会话 cwd 与项目 path 可能来自不同来源（pi 写入 / 用户选择），直接字符串比较会漏匹配。
 */
export function pathKey(input: string) {
  let path = input.replace(/\\/gu, '/')
  if (path.length > 1) path = path.replace(/\/+$/u, '')
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/**
 * 删除项目前的安全闸门：拒绝磁盘根目录、用户主目录、应用自身目录，
 * 以及任何“包含受保护数据”或“位于受保护目录内”的路径。
 */
export function assertDeletableProjectPath(input: string): void {
  const target = resolve(input)
  const root = parse(target).root
  if (pathKey(target) === pathKey(root)) throw new Error('不能删除磁盘根目录')
  const home = homedir()
  if (pathKey(target) === pathKey(home)) throw new Error('不能删除用户主目录')

  // 目标目录包含这些目录时，删除会连带毁掉 Pi 的数据或应用自身
  const mustStayOutside = [home, piAgentDir(), userDataDir()]
  for (const dir of mustStayOutside) {
    if (isPathInside(dir, target)) {
      throw new Error(`该目录包含受保护的数据（${dir}），已拒绝删除`)
    }
  }
  // 不允许删除 Pi 数据目录或应用目录内部的内容
  for (const dir of [piAgentDir(), userDataDir()]) {
    if (isPathInside(target, dir)) {
      throw new Error(`该路径位于受保护目录内（${dir}），已拒绝删除`)
    }
  }
  const appPath = app.getAppPath()
  if (pathKey(target) === pathKey(appPath) || isPathInside(appPath, target)) {
    throw new Error('不能删除 Pi Studio 自身所在的目录')
  }
}
