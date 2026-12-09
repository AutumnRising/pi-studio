import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, nativeTheme, net, Notification, protocol, shell } from 'electron'
import { dirname, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile, writeFile, mkdir, readdir, rmdir } from 'node:fs/promises'
import type {
  AppSettings,
  BootstrapData,
  CapabilityDeleteTarget,
  CapabilityTarget,
  ContextSaveRequest,
  DeleteProjectResult,
  DeleteSessionsResult,
  SessionForkRequest,
  SessionRenameRequest,
  EnhancePromptRequest,
  ExtensionUiRequest,
  MenuCommand,  ModelDraft,
  PiRecord,
  Project,
  ProviderDraft,
  RemoteUiAction,
  RemoteUiResult,
  SessionToolSetRequest
} from '@shared/types'
import { getProjects, getSettings, newProject, saveProjects, updateSettings } from './store'
import { appendSessionName, discoverRecentProjects, forkSession, listSessions, usageReport } from './sessions'
import { getPiInfo, getProviders } from './config'
import {
  deleteModel,
  deleteProvider,
  probeProvider,
  probeThinkingLevels,
  saveModel,
  saveProvider
} from './modelConfig'
import { enhancePrompt } from './promptEnhance'
import {
  ensureProviderOnline,
  getLocalStatus,
  isLocalServiceRunning,
  setLocalStatusSink,
  startLocalService,
  stopAllLocalServices,
  stopLocalService
} from './localServices'
import {
  BUILTIN_TOOL_NAMES,
  deleteCapability,
  listCapabilities,
  setCapabilityEnabled,
  setToolEnabled
} from './capabilities'
import { listContextDocs, saveContextDoc } from './contextDocs'
import { pruneSessionTools, resolveSessionToolArgs, setSessionToolProfile } from './sessionTools'
import { PiManager, resolvePiExecutable } from './piManager'
import { RemoteManager } from './remote'
import { listDir, readTextFile, writeTextFile } from './files'
import { TerminalManager } from './terminal'
import { destroyTray, ensureTray } from './tray'
import { isPathInside, pathKey, piSessionsDir, piSettingsFile, projectNameFromPath } from './paths'

let mainWindow: BrowserWindow | null = null
let piManager: PiManager
let terminalManager: TerminalManager
let remoteManager: RemoteManager

const isDev = !app.isPackaged

/**
 * 对话里的本地图片走专用协议：渲染进程是 file://，CSP 只放行 'self' / data: / blob:，
 * 直接写 file:///C:/x.png 会被拦掉。这里必须早于 app ready 注册。
 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'pi-image', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.ico', '.svg'])

/** 关闭窗口收进托盘：缓存开关，避免每次 close 都异步读盘 */
let closeToTray = false
/** 真正退出时为 true，让窗口的 close 事件放行 */
let isQuitting = false
let trayHintShown = false

/**
 * 图标用磁盘上的真实文件：打包后 app.asar 内部的路径 Windows 读不到，
 * 会让任务栏退回 Electron 默认图标。extraResources 会把它们放到 process.resourcesPath。
 */
function appIconFile(): string {
  const base = isDev ? join(app.getAppPath(), 'resources') : process.resourcesPath
  // Windows 的任务栏/Alt-Tab 只认 ICO，传 PNG 会退回 Electron 默认的原子图标
  return process.platform === 'win32' ? join(base, 'icon.ico') : join(base, 'icon.png')
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function quitFromTray(): void {
  isQuitting = true
  app.quit()
}

function mountTray(): void {
  ensureTray({ show: showMainWindow, quit: quitFromTray })
  if (trayHintShown) return
  trayHintShown = true
  try {
    // 开发版没有注册开始菜单快捷方式，通知可能不弹，失败也不影响主流程
    new Notification({
      title: 'Pi Studio 仍在运行',
      body: '窗口已收进系统托盘，点击托盘图标可以重新打开。',
      silent: true
    }).show()
  } catch {
    // 系统不支持通知时忽略
  }
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

function trusted(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  return mainWindow !== null && event.sender === mainWindow.webContents
}

interface PendingRemoteAction {
  resolve: (result: RemoteUiResult) => void
  timer: NodeJS.Timeout
}

const pendingRemoteActions = new Map<string, PendingRemoteAction>()

/**
 * 手机只能触发「打开会话 / 新建对话」，真正的 pi 进程由渲染进程按既有路径拉起，
 * 这里做一次带超时的请求-应答，避免主进程自己复制一套 pane 初始化逻辑。
 */
function requestRenderer(action: Omit<RemoteUiAction, 'id'>, timeoutMs = 60_000): Promise<RemoteUiResult> {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      resolve({ ok: false, error: '桌面窗口未打开' })
      return
    }
    const id = `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const timer = setTimeout(() => {
      pendingRemoteActions.delete(id)
      resolve({ id, ok: false, error: '桌面端没有响应，请稍后重试' })
    }, timeoutMs)
    pendingRemoteActions.set(id, { resolve, timer })
    mainWindow.webContents.send('remote:action', { ...action, id })
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#fbfbfc',
    title: 'Pi Studio',
    icon: appIconFile(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  // 显式再设一次窗口图标：Windows 有时不会用构造函数里的 icon 刷新任务栏按钮
  const windowIcon = nativeImage.createFromPath(appIconFile())
  if (!windowIcon.isEmpty()) mainWindow.setIcon(windowIcon)
  if (process.env.PI_STUDIO_ICON_DEBUG) {
    console.log(
      `[icon] packaged=${app.isPackaged} file=${appIconFile()} empty=${windowIcon.isEmpty()} size=${JSON.stringify(windowIcon.getSize())}`
    )
  }
  mainWindow.on('maximize', () => send('window:maximized', true))
  mainWindow.on('unmaximize', () => send('window:maximized', false))
  mainWindow.on('close', (event) => {
    if (isQuitting || !closeToTray) return
    event.preventDefault()
    mainWindow?.hide()
    mountTray()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const mod = input.control || input.meta
    if (!mod) return
    const key = input.key.toLowerCase()
    const map: Record<string, MenuCommand> = {
      k: 'view.commandPalette',
      n: 'file.newChat',
      o: 'file.openProject',
      b: input.shift ? 'view.toggleSidebar' : 'view.toggleRightPanel',
      j: 'view.toggleBottomPanel',
      l: 'view.theme',
      '/': 'help.shortcuts',
      ',': 'app.settings'
    }
    const command = map[key]
    if (command) {
      event.preventDefault()
      send('menu:command', command)
    }
  })

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  if (process.env.PI_STUDIO_SCREENSHOT) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          // 可选：在截图前执行一段渲染进程脚本，用来构造演示场景（仅测试用）
          if (process.env.PI_STUDIO_SCREENSHOT_SCRIPT) {
            const result = await mainWindow!.webContents.executeJavaScript(process.env.PI_STUDIO_SCREENSHOT_SCRIPT, true)
            if (result) console.log(`[scenario] ${String(result).slice(0, 400)}`)
            await new Promise((resolve) => setTimeout(resolve, Number(process.env.PI_STUDIO_SCREENSHOT_SCRIPT_WAIT || 9000)))
          }
          const out = process.env.PI_STUDIO_SCREENSHOT_PATH || join(app.getAppPath(), '_shots', `app-${Date.now()}.png`)
          await mkdir(join(out, '..'), { recursive: true })

          // 可选：依次切换路由，为每个页面各截一张图（仅测试用）
          const routes = (process.env.PI_STUDIO_SCREENSHOT_ROUTES || '').split(',').map((r) => r.trim()).filter(Boolean)
          if (routes.length > 0) {
            for (const route of routes) {
              await mainWindow!.webContents.executeJavaScript(
                `window.__piStudio.store.getState().navigate(${JSON.stringify(route)}); true`,
                true
              )
              await new Promise((resolve) => setTimeout(resolve, Number(process.env.PI_STUDIO_SCREENSHOT_ROUTE_WAIT || 1600)))
              const shot = await mainWindow!.webContents.capturePage()
              const file = out.replace(/\.png$/u, `-${route}.png`)
              await writeFile(file, shot.toPNG())
              console.log(`[screenshot] ${file}`)
            }
          } else {
            const image = await mainWindow!.webContents.capturePage()
            await writeFile(out, image.toPNG())
            console.log(`[screenshot] ${out}`)
          }
        } catch (error) {
          console.error('[screenshot] failed', error)
        } finally {
          app.quit()
        }
      }, Number(process.env.PI_STUDIO_SCREENSHOT_DELAY || 4200))
    })
  }
}

async function bootstrap(): Promise<BootstrapData> {
  const settings = await getSettings()
  let projects = await getProjects()
  // 目录被移动或删除后，清掉失效的项目记录，避免侧栏与文件树反复报错
  const alive = projects.filter((project) => existsSync(project.path))
  if (alive.length !== projects.length) projects = alive
  // 归一化后的路径写回磁盘（顺带清理失效项）
  await saveProjects(projects)
  if (projects.length === 0) {
    const recent = await discoverRecentProjects(6)
    projects = recent.map((item) => newProject(item.path, projectNameFromPath(item.path)))
    await saveProjects(projects)
  }
  const [pi, providers, sessions, usage] = await Promise.all([
    getPiInfo(settings.piCommand),
    getProviders(settings.piCommand),
    listSessions(),
    usageReport(180)
  ])
  const activeProject = projects
    .filter((project) => !project.archived)
    .slice()
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0]
  const capabilities = await listCapabilities(activeProject?.path)
  return {
    settings,
    projects,
    pi,
    providers,
    skills: capabilities.skills,
    plugins: capabilities.plugins,
    mcp: capabilities.mcp,
    tools: capabilities.tools,
    sessions,
    usage,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    userDataDir: app.getPath('userData')
  }
}

async function readDefaultProvider(): Promise<string | undefined> {
  try {
    const data = JSON.parse(await readFile(piSettingsFile(), 'utf8')) as { defaultProvider?: string }
    return typeof data.defaultProvider === 'string' ? data.defaultProvider : undefined
  } catch {
    return undefined
  }
}

function registerIpc(): void {
  ipcMain.handle('app:bootstrap', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return bootstrap()
  })

  ipcMain.handle('window:minimize', (event) => {
    if (trusted(event)) mainWindow?.minimize()
  })
  ipcMain.handle('window:toggle-maximize', (event) => {
    if (!trusted(event) || !mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.handle('window:close', (event) => {
    if (trusted(event)) mainWindow?.close()
  })
  ipcMain.handle('window:is-maximized', (event) => (trusted(event) ? Boolean(mainWindow?.isMaximized()) : false))

  ipcMain.handle('app:open-external', async (event, url: string) => {
    if (!trusted(event)) return
    if (/^https?:\/\//iu.test(url)) await shell.openExternal(url)
  })
  ipcMain.handle('app:show-item', (event, path: string) => {
    if (trusted(event)) shell.showItemInFolder(path)
  })
  ipcMain.handle('app:open-path', async (event, path: string) => {
    if (!trusted(event)) return 'untrusted sender'
    if (typeof path !== 'string' || !path.trim()) return '路径为空'
    return shell.openPath(path)
  })
  ipcMain.handle('app:pick-folder', async (event, title?: string) => {
    if (!trusted(event) || !mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: title || '选择项目文件夹',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('app:pick-files', async (event, title?: string) => {
    if (!trusted(event) || !mainWindow) return []
    const result = await dialog.showOpenDialog(mainWindow, {
      title: title || '选择文件',
      properties: ['openFile', 'multiSelections']
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('app:reload-bootstrap', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return bootstrap()
  })

  ipcMain.handle('projects:add', async (event, path: string): Promise<Project> => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const projects = await getProjects()
    const existing = projects.find((p) => pathKey(p.path) === pathKey(path))
    if (existing) {
      // 重新打开被归档的项目时自动恢复，避免“加了却看不见”
      existing.archived = false
      existing.lastOpenedAt = Date.now()
      await saveProjects(projects)
      return existing
    }
    const project = newProject(path, projectNameFromPath(path))
    projects.unshift(project)
    await saveProjects(projects)
    return project
  })
  ipcMain.handle('projects:rename', async (event, id: string, rawName: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const name = String(rawName ?? '')
      .replace(/[\r\n]+/gu, ' ')
      .trim()
      .slice(0, 60)
    if (!name) throw new Error('项目名称不能为空')
    const projects = await getProjects()
    const project = projects.find((p) => p.id === id)
    if (!project) throw new Error('项目不存在')
    project.name = name
    await saveProjects(projects)
    return projects
  })
  ipcMain.handle('projects:archive', async (event, id: string, archived: boolean) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const projects = await getProjects()
    const project = projects.find((p) => p.id === id)
    if (!project) throw new Error('项目不存在')
    project.archived = Boolean(archived)
    await saveProjects(projects)
    return projects
  })
  ipcMain.handle('projects:delete', async (event, id: string): Promise<DeleteProjectResult> => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const projects = await getProjects()
    const project = projects.find((p) => p.id === id)
    if (!project) throw new Error('项目不存在')
    // 「删除项目」只解除关联：删掉侧栏里的项目条目 + 该项目关联的会话记录。
    // **项目文件夹永远不动**：项目常常是随手选的已有目录，把它移进回收站会连带毁掉
    // 用户原本的东西（2026-12-09 改，原来的行为是连文件夹一起回收）。
    const sessionFiles = (await listSessions(project.path)).map((s) => s.file)
    // 会话记录只应该在 pi 的会话目录里；出现别处的路径说明数据不对，宁可不删
    for (const file of sessionFiles) {
      if (!isPathInside(file, piSessionsDir()) || !file.toLowerCase().endsWith('.jsonl')) {
        throw new Error('只能删除 pi 会话目录内的 .jsonl 记录')
      }
    }
    let trashedSessions = 0
    for (const file of sessionFiles) {
      try {
        await shell.trashItem(file)
        trashedSessions += 1
      } catch {
        // 会话文件可能已被其它进程删除
      }
    }
    const rest = projects.filter((p) => p.id !== id)
    await saveProjects(rest)
    await pruneSessionTools({ files: sessionFiles })
    return { projects: rest, sessions: await listSessions(), trashedSessions }
  })
  ipcMain.handle('projects:touch', async (event, id: string) => {
    if (!trusted(event)) return
    const projects = await getProjects()
    const project = projects.find((p) => p.id === id)
    if (project) {
      project.lastOpenedAt = Date.now()
      await saveProjects(projects)
    }
  })

  ipcMain.handle('sessions:list', async (event, projectPath?: string) => {
    if (!trusted(event)) return []
    return listSessions(projectPath)
  })
  ipcMain.handle('sessions:usage', async (event, days?: number) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return usageReport(days ?? 180)
  })
  ipcMain.handle('sessions:delete', async (event, file: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    if (!isPathInside(file, piSessionsDir()) || !file.toLowerCase().endsWith('.jsonl')) {
      throw new Error('只能删除 pi 会话目录内的 .jsonl 记录')
    }
    await shell.trashItem(file)
    await pruneSessionTools({ files: [file] })
    return listSessions()
  })
  // 时间回溯：从指定消息分叉出新的会话文件，源会话保持不变
  ipcMain.handle('sessions:fork', async (event, request: SessionForkRequest) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return forkSession(request)
  })
  // 重命名会话：已打开的交给 pi 追加 session_info（避免和它的写入交错），否则直接写文件
  ipcMain.handle('sessions:rename', async (event, request: SessionRenameRequest) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const name = String(request?.name ?? '')
      .replace(/[\r\n]+/gu, ' ')
      .trim()
    if (!name) throw new Error('会话名称不能为空')
    if (typeof request.sessionFile !== 'string' || !request.sessionFile.trim()) throw new Error('缺少会话文件')
    let writtenByPi = false
    if (request.paneId) {
      try {
        await piManager.command(request.paneId, { type: 'set_session_name', name })
        writtenByPi = true
      } catch {
        // 会话进程已退出时退回直接写文件
      }
    }
    if (!writtenByPi) await appendSessionName(request.sessionFile, name)
    return listSessions()
  })

  ipcMain.handle('sessions:delete-workspace', async (event, cwd: string): Promise<DeleteSessionsResult> => {
    if (!trusted(event)) throw new Error('untrusted sender')
    if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('缺少工作区路径')
    const root = piSessionsDir()
    const targets = (await listSessions(cwd)).filter((session) => pathKey(session.cwd) === pathKey(cwd))
    // 按会话文件夹整目录清理：即使该目录里的记录超出列表上限，也一并移入回收站
    const dirs = new Set(targets.map((session) => dirname(session.file)))
    let trashed = 0
    for (const dir of dirs) {
      if (!isPathInside(dir, root)) continue
      let names: string[] = []
      try {
        names = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.jsonl'))
      } catch {
        continue
      }
      for (const name of names) {
        const file = join(dir, name)
        if (!isPathInside(file, root)) continue
        try {
          await shell.trashItem(file)
          trashed += 1
        } catch {
          // 单个文件失败不影响其余记录
        }
      }
      try {
        // 已确认目录为空才移除；非空时 rmdir 会失败，不会误删新增文件
        if ((await readdir(dir)).length === 0) await rmdir(dir)
      } catch {
        // 目录仍被占用时保留，下次再清
      }
    }
    await pruneSessionTools({ dirs: [...dirs] })
    return { sessions: await listSessions(), trashed }
  })

  ipcMain.handle('capabilities:list', async (event, projectPath?: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return listCapabilities(projectPath)
  })
  ipcMain.handle('capabilities:set-enabled', async (event, target: CapabilityTarget, projectPath?: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return setCapabilityEnabled(target, projectPath)
  })
  ipcMain.handle(
    'capabilities:set-tool',
    async (event, name: string, enabled: boolean, projectPath?: string) => {
      if (!trusted(event)) throw new Error('untrusted sender')
      return setToolEnabled(name, enabled, projectPath)
    }
  )
  ipcMain.handle(
    'capabilities:delete',
    async (event, target: CapabilityDeleteTarget, projectPath?: string) => {
      if (!trusted(event)) throw new Error('untrusted sender')
      return deleteCapability(target, projectPath)
    }
  )
  ipcMain.handle('context:list', async (event, projectPath?: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return listContextDocs(projectPath)
  })
  ipcMain.handle('context:save', async (event, request: ContextSaveRequest) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return saveContextDoc(request)
  })
  ipcMain.handle('session-tools:set', async (event, request: SessionToolSetRequest) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return setSessionToolProfile(request)
  })

  ipcMain.handle('pi:start', async (event, paneId: string, options: { cwd: string; sessionFile?: string; modelKey?: string; thinkingLevel?: string; title?: string }) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const settings = await getSettings()
    // 会话级工具配置优先；返回 null 表示该会话没有自定义配置，沿用全局工具设置
    const sessionToolArgs = await resolveSessionToolArgs(options.cwd, options.sessionFile)
    // 工具逐项开关以 --tools 的 +/- 形式叠加到 pi 已解析的 defaultTools 上
    const toolModifiers = sessionToolArgs
      ? sessionToolArgs.tools
      : Object.keys(settings.toolOverrides ?? {})
          .filter((name) => BUILTIN_TOOL_NAMES.includes(name))
          .sort()
          .map((name) => `${settings.toolOverrides[name] ? '+' : '-'}${name}`)
    // 使用本地模型时，pi 启动的同时执行启动脚本，避免第一次请求打到离线服务
    const providerId = options.modelKey?.includes('/')
      ? options.modelKey.split('/')[0]
      : await readDefaultProvider()
    const onlineTask = providerId ? ensureProviderOnline(providerId) : Promise.resolve(undefined)
    // 分类总开关只在启动 pi 时生效：--no-skills / --no-extensions / --no-mcp
    const started = await piManager.start(
      paneId,
      {
        ...options,
        tools: toolModifiers,
        noBuiltinTools: sessionToolArgs?.noBuiltinTools ?? false,
        noSkills: settings.enableSkills === false,
        noExtensions: settings.enablePlugins === false,
        noMcp: settings.enableMcp === false
      },
      settings.piCommand
    )
    const localWarning = await onlineTask
    const model = started.model as PiRecord | undefined
    const modelKey =
      options.modelKey ?? (model?.provider && model?.id ? `${String(model.provider)}/${String(model.id)}` : undefined)
    remoteManager.registerPane(paneId, {
      cwd: options.cwd,
      sessionFile: started.sessionFile ?? options.sessionFile,
      model: modelKey,
      title: options.title
    })
    return { ...started, localWarning }
  })
  ipcMain.handle('pi:command', async (event, paneId: string, command: PiRecord, timeoutMs?: number) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    // 切换模型只切会话内的模型，不在这里启动本地服务：是否启动由连接状态控件或「自动启动」在新建对话时决定
    return piManager.command(paneId, command, timeoutMs)
  })
  ipcMain.handle('pi:stop', async (event, paneId: string) => {
    if (!trusted(event)) return
    await piManager.stop(paneId)
    remoteManager.unregisterPane(paneId)
  })
  ipcMain.handle('pi:respond-ui', async (event, paneId: string, response: PiRecord) => {
    if (!trusted(event)) return
    piManager.respondUi(paneId, response)
  })

  ipcMain.handle('files:list-dir', async (event, path: string) => {
    if (!trusted(event)) return []
    return listDir(path)
  })
  ipcMain.handle('files:read', async (event, path: string, root?: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return readTextFile(path, root)
  })
  ipcMain.handle('files:write', async (event, path: string, content: string, root?: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    await writeTextFile(path, content, root)
  })

  ipcMain.handle('terminal:create', async (event, id: string, cwd: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return terminalManager.create(id, cwd)
  })
  ipcMain.handle('terminal:write', async (event, id: string, data: string) => {
    if (!trusted(event)) return
    terminalManager.write(id, data)
  })
  ipcMain.handle('terminal:kill', async (event, id: string) => {
    if (!trusted(event)) return
    terminalManager.kill(id)
  })

  // 走主进程剪贴板，避免窗口未聚焦或 file:// 环境下 Web Clipboard 权限失败
  ipcMain.handle('clipboard:write', async (event, text: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    clipboard.writeText(String(text ?? ''))
  })
  // file:// 页面加载 http 图片会被 Chromium 的网络策略拦掉（命令行开关也无效），
  // 这里由主进程代取，转成 data URL 交给渲染层。只放行 http(s) 与图片类型，限 24MB。
  ipcMain.handle('image:remote', async (event, rawUrl: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    let target: URL
    try {
      target = new URL(String(rawUrl))
    } catch {
      throw new Error('图片地址无效')
    }
    if (!/^https?:$/u.test(target.protocol)) throw new Error('只支持 http / https 图片')
    const response = await net.fetch(target.toString(), {
      headers: { 'user-agent': 'Mozilla/5.0 (Pi Studio)', accept: 'image/*' }
    })
    if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`)
    const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!mime.startsWith('image/')) throw new Error('该地址不是图片')
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > 24 * 1024 * 1024) throw new Error('图片超过 24MB')
    return `data:${mime};base64,${buffer.toString('base64')}`
  })
  // 右键菜单的剪贴/粘贴：交给 Electron 自己的编辑命令，
  // 这样浏览器会走原生编辑管线，受控输入框（React 的 onChange）也能正常同步，
  // 撤销栈和选区的行为与 Ctrl+X/C/V 完全一致。
  ipcMain.handle('edit:command', async (event, action: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const contents = event.sender
    switch (action) {
      case 'cut':
        contents.cut()
        break
      case 'copy':
        contents.copy()
        break
      case 'paste':
        contents.paste()
        break
      case 'selectAll':
        contents.selectAll()
        break
      default:
        throw new Error(`未知的编辑命令：${action}`)
    }
  })
  ipcMain.handle('settings:get', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return getSettings()
  })
  ipcMain.handle('settings:update', async (event, patch: Partial<AppSettings>) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const next = await updateSettings(patch)
    nativeTheme.themeSource = next.theme === 'system' ? 'system' : next.theme
    // 托盘开关立即生效：关掉时把已存在的托盘图标一并收回
    if (next.closeToTray !== closeToTray) {
      closeToTray = next.closeToTray
      if (closeToTray) ensureTray({ show: showMainWindow, quit: quitFromTray })
      else destroyTray()
    }
    return next
  })
  ipcMain.handle('prompt:enhance', async (event, request: EnhancePromptRequest) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const settings = await getSettings()
    return enhancePrompt(settings.piCommand, request)
  })
  ipcMain.handle('remote:status', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.status()
  })
  ipcMain.on('remote:action-result', (event, result: RemoteUiResult) => {
    if (!trusted(event)) return
    const id = String(result?.id ?? '')
    const pending = pendingRemoteActions.get(id)
    if (!pending) return
    pendingRemoteActions.delete(id)
    clearTimeout(pending.timer)
    pending.resolve({ id, ok: !!result.ok, paneId: result.paneId, error: result.error })
  })
  ipcMain.handle('remote:update', async (event, patch) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.update(patch ?? {})
  })
  ipcMain.handle('remote:start', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.start()
  })
  ipcMain.handle('remote:stop', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.stop()
  })
  ipcMain.handle('remote:rotate-code', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.rotateCodeNow()
  })
  ipcMain.handle('remote:revoke', async (event, deviceId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.revoke(deviceId)
  })
  ipcMain.handle('remote:revoke-all', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.revokeAll()
  })
  ipcMain.handle('remote:download-cloudflared', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.installTunnel()
  })
  ipcMain.handle('remote:pick-cloudflared', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    if (!mainWindow) return ''
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 cloudflared 可执行文件',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: '可执行文件', extensions: ['exe', 'cmd'] }] : undefined
    })
    return result.canceled ? '' : (result.filePaths[0] ?? '')
  })
  ipcMain.handle('remote:download-ngrok', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.installNgrok()
  })
  ipcMain.handle('remote:pick-ngrok', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    if (!mainWindow) return ''
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 ngrok 可执行文件',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: '可执行文件', extensions: ['exe'] }] : undefined
    })
    return result.canceled ? '' : (result.filePaths[0] ?? '')
  })
  ipcMain.handle('remote:sakura-status', async (event, refresh?: boolean) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.sakuraPanel(refresh !== false)
  })
  ipcMain.handle('remote:sakura-tunnels', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    const panel = await remoteManager.sakuraPanel(true)
    return panel.tunnels
  })
  ipcMain.handle('remote:download-frpc', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.installFrpc()
  })
  ipcMain.handle('remote:pick-frpc', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    if (!mainWindow) return ''
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择樱花 frpc 可执行文件',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: '可执行文件', extensions: ['exe'] }] : undefined
    })
    return result.canceled ? '' : (result.filePaths[0] ?? '')
  })
  // 手机端安装包：单独更新，不用重装桌面端
  ipcMain.handle('remote:apk-status', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.apkStatus()
  })
  ipcMain.handle('remote:apk-check', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.apkCheck()
  })
  ipcMain.handle('remote:apk-download', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.apkDownload()
  })
  ipcMain.handle('remote:apk-reset', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.apkReset()
  })

  ipcMain.handle('remote:sakura-login', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    await remoteManager.openSakuraLogin()
  })
  ipcMain.handle('remote:sakura-checkin', async (event) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return remoteManager.sakuraCheckin()
  })
  // 模型配置：provider / 模型增删改、连通性探测、本地服务生命周期
  ipcMain.handle('models:save-provider', async (event, draft: ProviderDraft) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    // 关闭本地模式时先回收已拉起的进程，避免留下无人管理的服务
    if (!draft.local && isLocalServiceRunning(draft.id)) await stopLocalService(draft.id)
    await saveProvider(draft)
    return listProviders()
  })
  ipcMain.handle('models:delete-provider', async (event, id: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    await stopLocalService(id)
    await deleteProvider(id)
    return listProviders()
  })
  ipcMain.handle('models:save-model', async (event, providerId: string, draft: ModelDraft) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    await saveModel(providerId, draft)
    return listProviders()
  })
  ipcMain.handle('models:delete-model', async (event, providerId: string, modelId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    await deleteModel(providerId, modelId)
    return listProviders()
  })
  ipcMain.handle('models:probe', async (event, providerId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return probeProvider(providerId)
  })
  ipcMain.handle('models:probe-thinking-levels', async (event, providerId: string, modelId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return probeThinkingLevels(providerId, modelId)
  })
  ipcMain.handle('models:local-status', async (event, providerId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return getLocalStatus(providerId)
  })
  ipcMain.handle('models:start-local', async (event, providerId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return startLocalService(providerId)
  })
  ipcMain.handle('models:stop-local', async (event, providerId: string) => {
    if (!trusted(event)) throw new Error('untrusted sender')
    return stopLocalService(providerId)
  })
  ipcMain.handle('models:pick-script', async (event) => {
    if (!trusted(event) || !mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择本地模型启动脚本',
      properties: ['openFile'],
      filters: [
        { name: '脚本', extensions: ['bat', 'cmd', 'ps1', 'sh'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
}

async function listProviders(): Promise<Awaited<ReturnType<typeof getProviders>>> {
  const settings = await getSettings()
  return getProviders(settings.piCommand)
}

/**
 * 安装版的应用名是「Pi Studio」，若不管，userData 会从 %APPDATA%/pi-studio 变成
 * %APPDATA%/Pi Studio —— 老配置、页面偏好、手机配对记录看起来就"全没了"。
 * 这里固定回 pi-studio，让开发版与安装版共用同一份数据；
 * 显式传了 --user-data-dir（测试隔离）时不干预，避免破坏隔离。
 */
function pinUserDataDir(): void {
  if (process.argv.some((arg) => arg.startsWith('--user-data-dir'))) return
  const target = join(app.getPath('appData'), 'pi-studio')
  if (app.getPath('userData') === target) return
  mkdirSync(target, { recursive: true })
  app.setPath('userData', target)
}

async function main(): Promise<void> {
  pinUserDataDir()
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    // 已有实例被再次启动时，把藏在托盘里的窗口叫回来
    showMainWindow()
  })

  await app.whenReady()
  // 对话里的本地图片：pi-image://local/?p=<编码后的绝对路径> → 读磁盘。
  // 盘符不能出现在路径里（URL 会把它当主机名），所以整条路径放在查询参数。
  protocol.handle('pi-image', async (request) => {
    try {
      const target = new URL(request.url).searchParams.get('p')
      if (!target) return new Response('bad request', { status: 400 })
      if (!IMAGE_EXTENSIONS.has(extname(target).toLowerCase()) || !existsSync(target)) {
        return new Response('not found', { status: 404 })
      }
      return await net.fetch(pathToFileURL(target).toString())
    } catch {
      return new Response('bad request', { status: 400 })
    }
  })
  // AUMID 决定 Windows 的任务栏分组与图标缓存，必须和应用清单里的 appId 一致。
  // 改过 appId 的历史版本会把这个 ID 和 Electron 默认图标绑在图标缓存里，换新 ID 才会立刻刷新。
  app.setAppUserModelId('com.pistudio.desktop')
  nativeTheme.themeSource = 'light'
  // 上次开启过「关闭时收进托盘」，启动即准备好托盘图标
  closeToTray = (await getSettings()).closeToTray === true
  if (closeToTray) ensureTray({ show: showMainWindow, quit: quitFromTray })

  piManager = new PiManager((paneId, piEvent) => {
    send('pi:event', { paneId, event: piEvent })
    remoteManager.onPiEvent(paneId, piEvent)
    if (piEvent?.type === 'extension_ui_request') remoteManager.onUiRequest(paneId, piEvent)
  })
  remoteManager = new RemoteManager({
    pi: piManager,
    loadSettings: getSettings,
    saveSettings: updateSettings,
    send,
    listProjects: async () =>
      (await getProjects()).map((project) => ({
        id: project.id,
        name: project.name,
        path: project.path,
        archived: project.archived
      })),
    listSessions: () => listSessions(),
    openSession: (input) => requestRenderer({ action: 'open-session', ...input }),
    newSession: (projectId) => requestRenderer({ action: 'new-session', projectId }),
    closePane: (paneId) => requestRenderer({ action: 'close-pane', paneId }, 20_000),
    // 重新加载 = 停掉这个 pi 进程再按原会话文件拉起来，比关窗慢得多（大会话要重读整个文件），
    // 所以超时给到 90 秒；手机端不等这么久——它会先回「正在重新加载」，超时另有处理
    reloadPane: (paneId) => requestRenderer({ action: 'reload-pane', paneId }, 90_000),
    createProject: async (path, name) => {
      const result = await requestRenderer({ action: 'add-project', path, name })
      if (!result.ok) throw new Error(result.error || '电脑端没有添加这个项目')
      // 回执里的 id 是动作 id，不是项目 id：按路径把它查回来
      const wanted = pathKey(path)
      const project = (await getProjects()).find((item) => pathKey(item.path) === wanted)
      if (!project) throw new Error('项目加上了，但读不到它的记录')
      return {
        id: project.id,
        name: project.name,
        path: project.path,
        archived: project.archived
      }
    }
  })
  void remoteManager.init()
  terminalManager = new TerminalManager(() => mainWindow?.webContents ?? null)
  setLocalStatusSink((status) => send('models:local-status', status))
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showMainWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  // 退出前先结束 pi 与本地模型服务（启动脚本拉起的进程树），再真正退出
  let quitting = false
  app.on('before-quit', (event) => {
    isQuitting = true
    if (quitting) return
    quitting = true
    event.preventDefault()
    void Promise.allSettled([piManager.stopAll(), stopAllLocalServices(), remoteManager.dispose()]).finally(() => {
      terminalManager.killAll()
      app.exit(0)
    })
  })
}

void main().catch((error) => {
  console.error('[pi-studio] fatal startup error', error)
  app.exit(1)
})

export type { ExtensionUiRequest }
export { resolvePiExecutable }
