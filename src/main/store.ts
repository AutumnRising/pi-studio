import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { AppSettings, Project } from '@shared/types'
import { pathKey, userDataDir } from './paths'

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  density: 'comfortable',
  piCommand: 'pi',
  sendKey: 'enter',
  showThinking: true,
  expandTools: false,
  sidebarCollapsed: false,
  rightPanelOpen: true,
  enableSkills: true,
  enablePlugins: true,
  enableMcp: true,
  closeToTray: false,
  toolOverrides: {},
  localServices: {},
  sessionTools: {},
  remote: {
    enabled: false,
    port: 8787,
    tunnel: 'off',
    tunnelToken: '',
    fixedUrl: '',
    customUrl: '',
    listenLan: true,
    cloudflaredPath: '',
    ngrokToken: '',
    ngrokDomain: '',
    ngrokPath: '',
    sakuraToken: '',
    sakuraTunnelId: '',
    sakuraUrl: '',
    sakuraFrpcPath: '',
    sakuraSignin: false,
    sakuraSigninAt: '09:30',
    sakuraSigninLast: 0,
    sakuraSigninLastTry: 0,
    sakuraSigninResult: '',
    sakuraSigninResultDay: '',
    // 管理面默认放开（改会话名、切模型、开关技能都只是配置）；
    // 文件与终端是把机器交出去的能力，升级后由用户在电脑上逐项打开
    permissions: { manage: true, files: false, terminal: false }
  }
}

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(file, 'utf8')
    return { ...fallback, ...(JSON.parse(raw) as object) } as T
  } catch {
    return fallback
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

const settingsFile = (): string => join(userDataDir(), 'settings.json')
const projectsFile = (): string => join(userDataDir(), 'projects.json')

export async function getSettings(): Promise<AppSettings> {
  const settings = await readJson<AppSettings>(settingsFile(), DEFAULT_SETTINGS)
  // readJson 是浅合并：老版本的 settings.json 里的 remote 会整块覆盖默认值，
  // 因此新增的字段要在这里补，否则升级后 permissions 会是 undefined
  settings.remote = {
    ...DEFAULT_SETTINGS.remote,
    ...settings.remote,
    permissions: { ...DEFAULT_SETTINGS.remote.permissions, ...settings.remote?.permissions }
  }
  return settings
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings()
  const next: AppSettings = {
    ...current,
    ...patch,
    piCommand: (patch.piCommand ?? current.piCommand).trim() || 'pi'
  }
  await writeJson(settingsFile(), next)
  return next
}

export async function getProjects(): Promise<Project[]> {
  const data = await readJson<{ projects: Project[] }>(projectsFile(), { projects: [] })
  if (!Array.isArray(data.projects)) return []
  // 历史数据里可能存了 E://foo 这类非规范路径，读入时统一归一化并按路径去重
  const seen = new Set<string>()
  const projects: Project[] = []
  for (const project of data.projects) {
    if (!project || typeof project.path !== 'string') continue
    const path = resolve(project.path)
    const key = pathKey(path)
    if (seen.has(key)) continue
    seen.add(key)
    projects.push({ ...project, path, name: project.name || path })
  }
  return projects
}

export async function saveProjects(projects: Project[]): Promise<void> {
  await writeJson(projectsFile(), { projects })
}

export function newProject(path: string, name: string): Project {
  const now = Date.now()
  return {
    id: `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    path: resolve(path),
    name,
    addedAt: now,
    lastOpenedAt: now
  }
}
