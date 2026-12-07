#!/usr/bin/env node
/**
 * 打包 Android 手机端（Pi Remote）。
 *
 * 3.0.0 起手机端换成 Gradle + Kotlin + Compose，构建交给 Gradle 做，
 * 本脚本只负责：找工具链 → 跑 assembleRelease → 落盘到 dist-android/ 与 resources/ → 核对版本。
 *
 *   npm run android            # 构建并同步 resources/pi-studio-remote.apk
 *   npm run android -- --open  # 构建后打开输出目录
 *   npm run android -- --debug # 出 debug 包（装模拟器用，签名与 release 同一把密钥）
 *
 * 版本号唯一来源是 `android/gradle.properties` 的 pi.versionCode / pi.versionName，
 * 这里不再各存一份常量 —— 老脚本四处同步（Manifest + 脚本 + Api.java + apk.json）漏一处就出错。
 */
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  mkdirSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { writeApkManifest } from './apk-manifest.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ANDROID = join(ROOT, 'android')
const OUT_DIR = join(ROOT, 'dist-android')
const KEYSTORE = join(ANDROID, 'keystore', 'pi-remote.jks')
const PACKAGE = 'dev.pistudio.remote'

function log(message) {
  process.stdout.write(message + '\n')
}

function fail(message) {
  process.stderr.write('\n✗ ' + message + '\n')
  process.exit(1)
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** 从 gradle.properties 读版本号；读不到就直接失败，宁可不打包也别发错版本 */
function readVersion() {
  let text = ''
  try {
    text = readFileSync(join(ANDROID, 'gradle.properties'), 'utf8')
  } catch {
    fail('没有找到 android/gradle.properties')
  }
  const code = /^\s*pi\.versionCode\s*=\s*(\d+)\s*$/mu.exec(text)?.[1]
  const name = /^\s*pi\.versionName\s*=\s*([0-9][0-9A-Za-z.\-]*)\s*$/mu.exec(text)?.[1]
  if (!code || !name) fail('android/gradle.properties 里缺少 pi.versionCode / pi.versionName')
  return { code, name }
}

/**
 * 找 JDK。AGP 8 要 JDK 17+，本机装在 D:/java。
 * JAVA_HOME 指向 8/11 时也别硬失败：继续往下找能用的。
 */
function findJavaHome() {
  const candidates = [
    process.env.JAVA_HOME,
    'D:\\java',
    join(homedir(), '.jdks'),
    process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, 'Java') : '',
    process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, 'Eclipse Adoptium') : ''
  ].filter(Boolean)
  for (const home of candidates) {
    if (isFile(join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'))) return home
  }
  return process.env.JAVA_HOME || ''
}

/** Gradle：优先项目里的 wrapper，其次显式环境变量，最后本机已装路径 / PATH */
function findGradle() {
  const wrapper = join(ANDROID, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
  if (isFile(wrapper)) return wrapper
  const explicit = process.env.PI_GRADLE
  if (explicit && isFile(explicit)) return explicit
  const local = ['D:\\gradle\\gradle-8.9\\bin\\gradle.bat', '/opt/gradle/gradle-8.9/bin/gradle']
  for (const path of local) {
    if (isFile(path)) return path
  }
  return process.platform === 'win32' ? 'gradle.bat' : 'gradle'
}

/** Android SDK：写进 local.properties，缺了 AGP 会直接报「SDK location not found」 */
function ensureSdkProperty() {
  const file = join(ANDROID, 'local.properties')
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    'D:\\Android\\Sdk',
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '',
    join(homedir(), 'Android', 'Sdk')
  ].filter(Boolean)
  let existing = ''
  try {
    existing = readFileSync(file, 'utf8')
  } catch {
    /* 第一次构建没有这个文件，正常 */
  }
  const current = /^\s*sdk\.dir\s*=\s*(.+)$/mu.exec(existing)?.[1]?.trim()
  if (current && existsSync(current)) return
  const sdk = candidates.find((root) => existsSync(join(root, 'platforms')))
  if (!sdk) {
    fail(
      '没有找到 Android SDK。\n' +
        '  装好后设置 ANDROID_HOME，或手动写 android/local.properties（注意用正斜杠：sdk.dir=D:/Android/Sdk）'
    )
  }
  // 反斜杠路径会被 properties 当转义符吃掉，报「文件名、目录名或卷标语法不正确」
  const other = existing
    .split(/\r?\n/u)
    .filter((line) => line.trim() && !/^\s*sdk\.dir\s*=/u.test(line))
  writeFileSync(file, [...other, `sdk.dir=${sdk.replace(/\\/gu, '/')}`].join('\n') + '\n')
  log(`· sdk.dir=${sdk.replace(/\\/gu, '/')}`)
}

function run(command, args, env) {
  const isScript = /\.(bat|cmd)$/iu.test(command)
  const result =
    isScript && process.platform === 'win32'
      ? spawnSync(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/s', '/c', `"${[command, ...args].join(' ')}"`],
          { windowsVerbatimArguments: true, encoding: 'utf8', windowsHide: true, cwd: ANDROID, env }
        )
      : spawnSync(command, args, { encoding: 'utf8', windowsHide: true, cwd: ANDROID, env })

  if (result.error) fail(`${command} 运行失败：${result.error.message}`)
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) {
    fail(`${command} 退出码 ${result.status}\n${out.slice(-6000)}`)
  }
  return out
}

/**
 * 把 release 包同步到**已装桌面端**的 userData/remote/。
 *
 * 为什么：桌面端对外提供手机安装包时优先读这份（见 `src/main/remote/apkStore.ts`），
 * 所以改完手机端不必重装桌面端，手机「检查更新」就能拿到新包。
 * 只处 release：debug 包是模拟器调试用的，不该对外分发。
 */
function syncToInstalledDesktop(apkFile, meta) {
  const base =
    process.platform === 'win32' ? process.env.APPDATA
      : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
        : join(homedir(), '.config')
  if (!base) return ''
  const appDir = join(base, 'pi-studio')
  if (!existsSync(appDir)) return ''
  const dir = join(appDir, 'remote')
  mkdirSync(dir, { recursive: true })
  copyFileSync(apkFile, join(dir, 'pi-studio-remote.apk'))
  writeFileSync(join(dir, 'pi-studio-remote.apk.json'), `${meta}\n`)
  return dir
}

function humanSize(bytes) {
  if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  return Math.round(bytes / 1024) + ' KB'
}

/** 用 build-tools 的 aapt2 复核 apk 里的版本号；找不到工具就跳过（不是致命错误） */
function verifyApk(apk, version) {
  const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, 'D:\\Android\\Sdk']
    .filter(Boolean)
    .find((root) => existsSync(join(root, 'build-tools')))
  if (!sdk) return
  const dir = join(sdk, 'build-tools')
  const aapt2 = readdirSync(dir)
    .map((name) => join(dir, name, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'))
    .filter((path) => isFile(path))
    .sort()
    .pop()
  if (!aapt2) return
  const out = run(aapt2, ['dump', 'badging', apk], process.env)
  const line = out.split(/\r?\n/u).find((item) => item.startsWith('package:')) ?? ''
  const code = /versionCode='(\d+)'/u.exec(line)?.[1]
  const name = /versionName='([^']+)'/u.exec(line)?.[1]
  log(`  ${line}`)
  if (code !== version.code || name !== version.name) {
    fail(`apk 里的版本是 ${name}(${code})，与 gradle.properties 的 ${version.name}(${version.code}) 不一致`)
  }
}

async function main() {
  const version = readVersion()
  const variant = process.argv.includes('--debug') ? 'debug' : 'release'
  const task = variant === 'debug' ? ':app:assembleDebug' : ':app:assembleRelease'

  ensureSdkProperty()
  if (!isFile(KEYSTORE)) fail(`缺少签名密钥 ${KEYSTORE}（用 keytool 生成，别名 pi-remote）`)

  const javaHome = findJavaHome()
  const gradle = findGradle()
  const env = { ...process.env }
  if (javaHome) env.JAVA_HOME = javaHome
  // 缓存放 D 盘：C 盘只剩几 GB，Compose 依赖一拉就是几个 G
  if (!env.GRADLE_USER_HOME && existsSync('D:\\gradle-home')) env.GRADLE_USER_HOME = 'D:\\gradle-home'

  log(`· 版本 ${version.name} (${version.code}) · ${variant}`)
  log(`· JAVA_HOME ${javaHome || '(继承)'}`)
  log(`· GRADLE_USER_HOME ${env.GRADLE_USER_HOME || '(默认)'}`)
  log(`· 运行 ${task}`)
  const output = run(gradle, [task, '--console=plain', '--stacktrace'], env)
  const failure = /^FAILURE$/m.exec(output)
  if (failure) fail('Gradle 构建失败\n' + output.slice(-4000))

  const apk = join(ANDROID, 'app', 'build', 'outputs', 'apk', variant, `${variant === 'debug' ? 'app-debug' : 'app-release'}.apk`)
  if (!isFile(apk)) fail(`构建没有产出 ${apk}`)

  mkdirSync(OUT_DIR, { recursive: true })
  const fileName = `pi-remote-${version.name}.apk`
  const target = join(OUT_DIR, fileName)
  copyFileSync(apk, target)
  copyFileSync(apk, join(ROOT, 'resources', 'pi-studio-remote.apk'))

  // 手机端「检查更新」靠这份元数据：服务端没有 aapt，不解析 apk，只读这里
  const builtAt = Date.now()
  const meta = JSON.stringify(
    {
      versionName: version.name,
      versionCode: Number(version.code),
      size: statSync(target).size,
      builtAt
    },
    null,
    2
  )
  writeFileSync(join(ROOT, 'resources', 'pi-studio-remote.apk.json'), `${meta}\n`)

  // 发布清单（桌面端据此单独更新手机安装包）；CI 生成的是同一份，两边共用一个脚本
  writeApkManifest({ apk: target, outDir: OUT_DIR, versionName: version.name, versionCode: Number(version.code), builtAt })

  log(`\n✓ ${target}  (${humanSize(statSync(target).size)})`)
  log('  已同步到 resources/pi-studio-remote.apk，手机浏览器可直接下载安装')
  log('  已生成 dist-android/pi-remote-latest.json（发 Release 时一并上传）')
  if (variant === 'release') {
    verifyApk(target, version)
    const dir = syncToInstalledDesktop(target, meta)
    log(dir ? `  已同步到 ${dir}，已装的桌面端直接就能对外提供这份` : '  （本机没装桌面版，跳过 userData 同步）')
  }

  if (process.argv.includes('--open')) {
    if (process.platform === 'win32') run('explorer.exe', [target], process.env)
    else if (process.platform === 'darwin') run('open', [target], process.env)
    else run('xdg-open', [target], process.env)
  }
}

main().catch((error) => fail(error?.stack ?? String(error)))
