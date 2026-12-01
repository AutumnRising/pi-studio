const { existsSync } = require('node:fs')
const { join } = require('node:path')

/**
 * electron-builder 配置。
 *
 * 为什么不写在 package.json 的 build 字段里：electronDist 只在「本机已经有
 * node_modules/electron/dist」时才该生效。本机默认解包路径会卡死在
 * "unpacking default Electron distribution"（代理环境），所以本地必须指到已解包的目录；
 * 但 CI 上 npm ci 之后该目录未必存在，硬编码会让打包直接报
 * "The specified electronDist does not exist"。这里按存在与否决定，两边都能跑。
 */
const localElectronDist = join(__dirname, 'node_modules', 'electron', 'dist')

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'com.pistudio.desktop',
  productName: 'Pi Studio',
  copyright: 'Copyright © 2026 Pi Studio contributors',
  directories: {
    output: 'dist',
    buildResources: 'build'
  },
  files: [
    'out/**/*',
    'resources/**/*',
    'package.json',
    '!node_modules/**/{test,__tests__,tests,example,examples,docs,coverage,benchmark,benchmarks}/**',
    '!node_modules/**/*.{md,markdown,map}'
  ],
  electronLanguages: ['zh-CN', 'en-US'],
  asar: true,
  afterPack: 'scripts/after-pack.cjs',
  extraResources: [
    { from: 'resources/icon.png', to: 'icon.png' },
    { from: 'resources/icon.ico', to: 'icon.ico' },
    { from: 'resources/tray.ico', to: 'tray.ico' }
  ],
  win: {
    icon: 'build/icon.ico',
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'portable', arch: ['x64'] }
    ],
    artifactName: '${productName}-${version}-${arch}.${ext}'
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Pi Studio',
    deleteAppDataOnUninstall: false,
    include: 'installer.nsh',
    artifactName: 'Pi-Studio-Setup-${version}.${ext}'
  },
  portable: {
    artifactName: 'Pi-Studio-Portable-${version}.${ext}'
  }
}

if (existsSync(join(localElectronDist, 'electron.exe'))) {
  config.electronDist = localElectronDist
}

module.exports = config
