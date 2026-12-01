import { Menu, Tray, app, nativeImage } from 'electron'
import { join } from 'node:path'

let tray: Tray | null = null

/**
 * 托盘图标必须是磁盘上的真实文件：打包后 app.asar 里的路径部分 Windows API 读不到。
 * 打包时通过 extraResources 把 resources/tray.ico 放到 process.resourcesPath。
 */
function trayIconFile(): string {
  return app.isPackaged ? join(process.resourcesPath, 'tray.ico') : join(app.getAppPath(), 'resources', 'tray.ico')
}

export interface TrayHandlers {
  show: () => void
  quit: () => void
}

/** 已存在时直接复用，避免重复创建留下多个图标 */
export function ensureTray(handlers: TrayHandlers): void {
  if (tray && !tray.isDestroyed()) return
  const image = nativeImage.createFromPath(trayIconFile())
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
  tray.setToolTip('Pi Studio')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 Pi Studio', click: handlers.show },
      { type: 'separator' },
      { label: '退出 Pi Studio', click: handlers.quit }
    ])
  )
  // 单击与双击都回到主界面：Windows 上单击更符合直觉
  tray.on('click', handlers.show)
  tray.on('double-click', handlers.show)
}

export function destroyTray(): void {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}

export function hasTray(): boolean {
  return tray !== null && !tray.isDestroyed()
}
