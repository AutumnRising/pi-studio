import { app } from 'electron'
import { homedir } from 'node:os'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'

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

// 这里原本有个 assertDeletableProjectPath（删除项目前拒绝磁盘根目录 / 用户主目录 /
// Pi 数据目录 / 应用自身目录）。2026-12-09 起「删除项目」不再动项目文件夹，
// 那道闸门就没有保护对象了，所以删掉；现在要守的是「会话文件必须真的在 pi 的
// 会话目录里」——见 index.ts 的 projects:delete。
