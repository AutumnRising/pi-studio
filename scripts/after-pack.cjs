const { readFile, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit')

/**
 * electron-builder 的 afterPack 钩子：给 win-unpacked 的 exe 写入品牌图标。
 *
 * 为什么要自己写：构建里指定了 electronDist（本地 node_modules/electron/dist），
 * 走这条路 electron-builder 只做拷贝 + asar 完整性，不会替换 exe 图标，
 * 结果任务栏、Alt-Tab、资源管理器里都是 Electron 的原子图标。
 * 用 resedit 直接把 build/icon.ico 写进 exe 的图标资源组，效果与官方打包一致。
 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  const exePath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  const icoPath = join(context.packager.projectDir, 'build', 'icon.ico')

  const exe = NtExecutable.from(await readFile(exePath), { ignoreCert: true })
  const res = NtExecutableResource.from(exe)
  const iconFile = Data.IconFile.from(await readFile(icoPath))

  // 复用 exe 里已有的图标组（Electron 自带一个），保留它的 id 与语言
  const groups = Resource.IconGroupEntry.fromEntries(res.entries)
  const target = groups[0] ?? { id: 1, lang: 1033 }
  Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    target.id,
    target.lang,
    iconFile.icons.map((item) => item.data)
  )

  res.outputResource(exe)
  await writeFile(exePath, Buffer.from(exe.generate()))
  console.log(`[after-pack] 已写入 exe 图标 → ${exePath}`)
}
