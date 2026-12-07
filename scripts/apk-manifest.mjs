/**
 * 生成 `pi-remote-latest.json` —— 桌面端「检查手机端更新」读的那份清单。
 *
 * 为什么单独一个脚本：这份清单同时被两处用到（本地 `npm run android`、CI 发 Release），
 * 字段必须一模一样，写两遍迟早漂移。桌面端从
 * `.../releases/latest/download/pi-remote-latest.json` 拉它，比对 versionCode 后
 * 再拉同目录下的 apk，于是**更新手机端不用重装桌面端**。
 *
 * 用法：
 *   node scripts/apk-manifest.mjs            # 从 resources/ 读，输出到 dist/
 *   node scripts/apk-manifest.mjs dist-android
 *   import { writeApkManifest } from './apk-manifest.mjs'   # build-apk.mjs 用
 */
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..')

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/**
 * @param {object} o
 * @param {string} o.apk 安装包文件
 * @param {string} o.outDir 输出目录（apk 不在这里会被复制一份）
 * @param {string} o.versionName
 * @param {number} o.versionCode
 * @param {number} [o.builtAt]
 * @returns {string} 清单路径
 */
export function writeApkManifest({ apk, outDir, versionName, versionCode, builtAt }) {
  const size = statSync(apk).size
  if (size < 200 * 1024) throw new Error(`${basename(apk)} 只有 ${size} 字节，不像完整的安装包`)
  mkdirSync(outDir, { recursive: true })
  const fileName = `pi-remote-${versionName}.apk`
  const target = join(outDir, fileName)
  if (resolve(apk) !== resolve(target)) copyFileSync(apk, target)

  const manifest = join(outDir, 'pi-remote-latest.json')
  writeFileSync(
    manifest,
    `${JSON.stringify(
      {
        versionName,
        versionCode: Number(versionCode),
        builtAt: Number(builtAt) || Date.now(),
        size,
        file: fileName,
        sha256: sha256(target)
      },
      null,
      2
    )}\n`,
    'utf8'
  )
  return manifest
}

// —— 命令行入口（CI 用）——
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = resolve(process.argv[2] || join(ROOT, 'dist'))
  const apk = join(ROOT, 'resources', 'pi-studio-remote.apk')
  // 版本号只认 android/gradle.properties（清单里那份早就不写了）
  const props = readFileSync(join(ROOT, 'android', 'gradle.properties'), 'utf8')
  const name = /^pi\.versionName=(.+)$/m.exec(props)?.[1]?.trim()
  const code = /^pi\.versionCode=(.+)$/m.exec(props)?.[1]?.trim()
  if (!name || !code) throw new Error('android/gradle.properties 里没有 pi.versionName / pi.versionCode')

  let builtAt = 0
  try {
    builtAt = Number(JSON.parse(readFileSync(join(ROOT, 'resources', 'pi-studio-remote.apk.json'), 'utf8')).builtAt) || 0
  } catch {
    // 没有元数据就用当前时间，不影响校验
  }

  const manifest = writeApkManifest({ apk, outDir, versionName: name, versionCode: Number(code), builtAt })
  console.log(`✓ ${manifest}`)
  console.log(`  ${JSON.parse(readFileSync(manifest, 'utf8')).file}`)
}
