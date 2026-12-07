import { contextBridge, ipcRenderer } from 'electron'
import type { AppSettings, MenuCommand, PiRecord, RemoteUiAction, RemoteUiResult, WindowApi } from '@shared/types'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: WindowApi = {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (cb) => subscribe('window:maximized', cb)
  },
  clipboard: {
    write: (text) => ipcRenderer.invoke('clipboard:write', text)
  },
  edit: {
    command: (action) => ipcRenderer.invoke('edit:command', action)
  },
  app: {
    bootstrap: () => ipcRenderer.invoke('app:bootstrap'),    openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
    showItemInFolder: (path) => ipcRenderer.invoke('app:show-item', path),
    openPath: (path) => ipcRenderer.invoke('app:open-path', path),
    pickFolder: (title) => ipcRenderer.invoke('app:pick-folder', title),
    pickFiles: (title) => ipcRenderer.invoke('app:pick-files', title),
    reloadBootstrap: () => ipcRenderer.invoke('app:reload-bootstrap'),
    onMenuCommand: (cb) => subscribe<MenuCommand>('menu:command', cb)
  },
  image: {
    remote: (url) => ipcRenderer.invoke('image:remote', url)
  },
  projects: {
    add: (path) => ipcRenderer.invoke('projects:add', path),
    touch: (id) => ipcRenderer.invoke('projects:touch', id),
    rename: (id, name) => ipcRenderer.invoke('projects:rename', id, name),
    archive: (id, archived) => ipcRenderer.invoke('projects:archive', id, archived),
    delete: (id) => ipcRenderer.invoke('projects:delete', id)
  },
  sessions: {
    list: (projectPath) => ipcRenderer.invoke('sessions:list', projectPath),
    usage: (days) => ipcRenderer.invoke('sessions:usage', days),
    rename: (request) => ipcRenderer.invoke('sessions:rename', request),
    delete: (file) => ipcRenderer.invoke('sessions:delete', file),
    deleteWorkspace: (cwd) => ipcRenderer.invoke('sessions:delete-workspace', cwd),
    fork: (request) => ipcRenderer.invoke('sessions:fork', request)
  },
  pi: {
    start: (paneId, options) => ipcRenderer.invoke('pi:start', paneId, options),
    command: (paneId, command: PiRecord, timeoutMs) => ipcRenderer.invoke('pi:command', paneId, command, timeoutMs),
    stop: (paneId) => ipcRenderer.invoke('pi:stop', paneId),
    respondUi: (paneId, response) => ipcRenderer.invoke('pi:respond-ui', paneId, response),
    onEvent: (cb) => subscribe('pi:event', cb)
  },
  files: {
    listDir: (path) => ipcRenderer.invoke('files:list-dir', path),
    readFile: (path, root) => ipcRenderer.invoke('files:read', path, root),
    writeFile: (path, content, root) => ipcRenderer.invoke('files:write', path, content, root)
  },
  terminal: {
    create: (id, cwd) => ipcRenderer.invoke('terminal:create', id, cwd),
    write: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
    kill: (id) => ipcRenderer.invoke('terminal:kill', id),
    onData: (cb) => subscribe('terminal:data', cb),
    onExit: (cb) => subscribe('terminal:exit', cb)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch: Partial<AppSettings>) => ipcRenderer.invoke('settings:update', patch)
  },
  sessionTools: {
    set: (request) => ipcRenderer.invoke('session-tools:set', request)
  },
  capabilities: {
    list: (projectPath) => ipcRenderer.invoke('capabilities:list', projectPath),
    setEnabled: (target, projectPath) => ipcRenderer.invoke('capabilities:set-enabled', target, projectPath),
    setTool: (name, enabled, projectPath) => ipcRenderer.invoke('capabilities:set-tool', name, enabled, projectPath),
    delete: (target, projectPath) => ipcRenderer.invoke('capabilities:delete', target, projectPath)
  },
  context: {
    list: (projectPath) => ipcRenderer.invoke('context:list', projectPath),
    save: (request) => ipcRenderer.invoke('context:save', request)
  },
  models: {
    saveProvider: (draft) => ipcRenderer.invoke('models:save-provider', draft),
    deleteProvider: (id) => ipcRenderer.invoke('models:delete-provider', id),
    saveModel: (providerId, draft) => ipcRenderer.invoke('models:save-model', providerId, draft),
    deleteModel: (providerId, modelId) => ipcRenderer.invoke('models:delete-model', providerId, modelId),
    probe: (providerId) => ipcRenderer.invoke('models:probe', providerId),
    probeThinkingLevels: (providerId, modelId) =>
      ipcRenderer.invoke('models:probe-thinking-levels', providerId, modelId),
    localStatus: (providerId) => ipcRenderer.invoke('models:local-status', providerId),
    startLocal: (providerId) => ipcRenderer.invoke('models:start-local', providerId),
    stopLocal: (providerId) => ipcRenderer.invoke('models:stop-local', providerId),
    pickScript: () => ipcRenderer.invoke('models:pick-script'),
    onLocalStatus: (cb) => subscribe('models:local-status', cb)
  },
  prompt: {
    enhance: (request) => ipcRenderer.invoke('prompt:enhance', request)
  },
  remote: {
    status: () => ipcRenderer.invoke('remote:status'),
    update: (patch) => ipcRenderer.invoke('remote:update', patch),
    start: () => ipcRenderer.invoke('remote:start'),
    stop: () => ipcRenderer.invoke('remote:stop'),
    rotateCode: () => ipcRenderer.invoke('remote:rotate-code'),
    revoke: (deviceId) => ipcRenderer.invoke('remote:revoke', deviceId),
    revokeAll: () => ipcRenderer.invoke('remote:revoke-all'),
    downloadCloudflared: () => ipcRenderer.invoke('remote:download-cloudflared'),
    pickCloudflared: () => ipcRenderer.invoke('remote:pick-cloudflared'),
    downloadNgrok: () => ipcRenderer.invoke('remote:download-ngrok'),
    pickNgrok: () => ipcRenderer.invoke('remote:pick-ngrok'),
    sakuraStatus: (refresh) => ipcRenderer.invoke('remote:sakura-status', refresh),
    sakuraTunnels: () => ipcRenderer.invoke('remote:sakura-tunnels'),
    downloadFrpc: () => ipcRenderer.invoke('remote:download-frpc'),
    pickFrpc: () => ipcRenderer.invoke('remote:pick-frpc'),
    apkStatus: () => ipcRenderer.invoke('remote:apk-status'),
    apkCheck: () => ipcRenderer.invoke('remote:apk-check'),
    apkDownload: () => ipcRenderer.invoke('remote:apk-download'),
    apkReset: () => ipcRenderer.invoke('remote:apk-reset'),
    openSakuraLogin: () => ipcRenderer.invoke('remote:sakura-login'),
    sakuraCheckin: () => ipcRenderer.invoke('remote:sakura-checkin'),
    onStatus: (cb) => subscribe('remote:status', cb),
    onSakura: (cb) => subscribe('remote:sakura', cb),
    onDownload: (cb) => subscribe('remote:download', cb),
    onSettings: (cb) => subscribe('app:settings', cb),
    onAction: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, action: RemoteUiAction): void => {
        Promise.resolve()
          .then(() => handler(action))
          .catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
          .then((result: Omit<RemoteUiResult, 'id'>) => {
            ipcRenderer.send('remote:action-result', { ...result, id: action.id })
          })
      }
      ipcRenderer.on('remote:action', listener)
      return () => ipcRenderer.removeListener('remote:action', listener)
    }
  },
  dialogs: {
    onExtensionUi: (cb) => subscribe('dialogs:extension-ui', cb)
  }
}

contextBridge.exposeInMainWorld('piStudio', api)
