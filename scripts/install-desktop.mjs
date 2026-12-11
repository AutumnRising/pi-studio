#!/usr/bin/env node
/**
 * 本机升级桌面版 Pi Studio（开发自用，不入库产物）。
 *
 * 为什么不用手点安装包：
 * 1) 应用正在跑的时候装，NSIS 会撞上「文件被占用」，装出半套；必须先停干净。
 * 2) 停进程必须**按 PID 且只停装在这个目录里的**，绝不能 taskkill /IM 一把梭
 *    （红线：这台机器上还有别家 Electron 应用，一把梭会把用户自己的工作干掉）。
 * 3) 装完要能证明装的是哪一版、里面内嵌的手机包是哪一版——不然「升级了」只是感觉。
 *
 * 用法：
 *   node scripts/install-desktop.mjs                  # 找 dist / dist-local* 里最新的 Setup 包
 *   node scripts/install-desktop.mjs --installer=dist/Pi-Studio-Setup-0.1.15.exe
 *   node scripts/install-desktop.mjs --kill --launch  # 停掉正在跑的老进程，装完重新打开
 *   node scripts/install-desktop.mjs --wait --launch  # 不动进程，等你自己关掉应用再装（见下）
 *   node scripts/install-desktop.mjs --dry-run        # 只报告，不动任何东西
 *
 * --wait 是给「升级命令就跑在 Pi Studio 里面」这种情形用的（应用里开的会话就是子进程，
 * 一 --kill 把自己也带走，安装做到一半没人接着跑）。在应用外面把这条命令挂着，
 * 用户什么时候关应用，它什么时候接着装；装完 --launch 重新打开。
 *
 * 只覆盖程序文件，不碰 %APPDATA%\pi-studio（配置、会话、手机配对记录都在那儿）。
 */
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ROOT = path.resolve(import.meta.dirname, '..')

const args = process.argv.slice(2)
const has = (flag) => args.includes(`--${flag}`)
const opt = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : ''
}
const DRY = has('dry-run')
const KILL = has('kill')
const WAIT = has('wait')
const LAUNCH = has('launch')

/** PowerShell 输出里有中文路径，统一按 UTF8 取，否则拿到的是乱码 */
function ps(script) {
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`],
    { encoding: 'utf8', windowsHide: true }
  )
  return (r.stdout || '').trim()
}

function fail(msg) {
  console.error(`✗ ${msg}`)
  process.exit(1)
}

// —— 1. 找到要装的安装包 ——

function findInstaller() {
  const given = opt('installer')
  if (given) {
    const p = path.isAbsolute(given) ? given : path.join(ROOT, given)
    if (!fs.existsSync(p)) fail(`安装包不存在：${p}`)
    return p
  }
  // 不写死版本号：把 dist 与所有 dist-local* 扫一遍，取最近构建的那份
  const dirs = ['dist', ...fs.readdirSync(ROOT).filter((d) => d.startsWith('dist-local'))]
  const found = []
  for (const dir of dirs) {
    const abs = path.join(ROOT, dir)
    if (!fs.existsSync(abs)) continue
    for (const name of fs.readdirSync(abs)) {
      if (/^Pi-Studio-Setup-.*\.exe$/i.test(name)) found.push(path.join(abs, name))
    }
  }
  if (!found.length) fail('没找到 Pi-Studio-Setup-*.exe，先跑 electron-builder 或 --installer= 指个路径')
  // 同名多份时取最近构建的
  found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  return found[0]
}

const installer = findInstaller()
const wantVersion = path.basename(installer).replace(/^Pi-Studio-Setup-/i, '').replace(/\.exe$/i, '')

// —— 2. 本机装在哪、装的是哪一版 ——

function installed() {
  // 注意：这段走的是 `powershell -Command "…"`，**脚本里不能写 `#` 注释** ——
  // 换行在命令行传递过程中会被压掉，`#` 会把后面整段脚本全吞（表现为输出全空、也不报错）。
  // 安装器自己探测目录看的是 HKCU\Software\<APP_GUID>\InstallLocation，卸载项里那份常是空的
  // （静默安装不写），所以把前者也读出来一并核对。
  const text = ps(`
    $k = Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* |
      Where-Object { $_.DisplayName -like 'Pi Studio*' } | Select-Object -First 1
    if (-not $k) { return }
    $dir = $k.InstallLocation
    if (-not $dir -and $k.UninstallString) {
      $u = $k.UninstallString.Trim()
      if ($u -match '^"([^"]+)"') { $dir = Split-Path $matches[1] }
      elseif ($u) { $dir = Split-Path ($u -split ' /')[0] }
    }
    "VER=" + $k.DisplayVersion
    "DIR=" + $dir
    $g = $k.PSChildName
    "LOC=" + (Get-ItemProperty "HKCU:\\Software\\$g" -ErrorAction SilentlyContinue).InstallLocation
  `)
  const ver = /VER=(.*)/.exec(text)?.[1]?.trim() || ''
  const dir = /DIR=(.*)/.exec(text)?.[1]?.trim() || ''
  const loc = /LOC=(.*)/.exec(text)?.[1]?.trim() || ''
  if (!ver) return null
  return {
    version: ver,
    dir: dir.replace(/\\+$/, ''),
    exe: path.join(dir, 'Pi Studio.exe'),
    // 安装器认目录就靠这个；空着就说明下次升级会退回默认目录（历史上就这么把 D 盘装到 C 盘）
    registered: loc
  }
}

/** 内嵌手机包是哪一版——装完必须核对，桌面端 /app.apk 与「检查更新」读的就是它 */
function bundledApk(asarPath) {
  if (!fs.existsSync(asarPath)) return null
  // 直接用仓库里的 @electron/asar，不走 npx（npx 会去网上找包，离线就拼不回）
  const asar = createRequire(import.meta.url)('@electron/asar')
  // **必须重试**：安装器刚写完 app.asar 的那一两秒里读它会失败（文件还在刷盘/还被安装器拿着），
  // 2026-12-11 装 0.1.27 时就是这样报了一次「内嵌手机包 读不到」，而 30 秒后同一段代码读得好好的（3.0.29/44）。
  // 「读不到」不等于「没打包进去」：这里把它当暂时性错误，别报成异常——否则每次装机都会多出一条假故障。
  let lastError = null
  for (let i = 0; i < 10; i += 1) {
    try {
      const raw = asar.extractFile(asarPath, 'resources/pi-studio-remote.apk.json').toString('utf8')
      const meta = JSON.parse(raw)
      return `${meta.versionName}(${meta.versionCode}) 构建于 ${new Date(meta.builtAt).toLocaleString('zh-CN', { hour12: false })}`
    } catch (e) {
      lastError = e
      spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 1500'], { windowsHide: true })
    }
  }
  return `读不到（${lastError ? String(lastError.message).slice(0, 40) : '未知原因'}；重试 10 次仍失败）`
}

const before = installed()
console.log(`安装包  ${path.relative(ROOT, installer)}  ${wantVersion}`)
console.log(`已安装  ${before ? `${before.version}  @ ${before.dir}` : '（没装过）'}`)
if (before) console.log(`内嵌手机包  ${bundledApk(path.join(before.dir, 'resources', 'app.asar')) || '读不到'}`)
if (before) {
  console.log(
    `安装记录  InstallLocation=[${before.registered || '空'}]` +
      (before.registered ? '' : '  ← 安装器探测不到，下次升级会退回默认目录')
  )
}

// 同号不同内容的情形很常见（改了手机端就重打），所以不是报错，是要一句确认
if (before && before.version === wantVersion && !has('force')) {
  console.log(`\n版本号相同（${wantVersion}）。内容可能不一样（比如只重打了内嵌的手机包）——确认要重装请加 --force`)
  process.exit(0)
}

// —— 3. 停掉正在跑的实例（只停这个安装目录里的进程）——

function runningPids(dir) {
  if (!dir) return ''
  const esc = dir.replace(/'/g, "''")
  return ps(
    `Get-CimInstance Win32_Process -Filter "Name='Pi Studio.exe'" | ` +
      `Where-Object { $_.ExecutablePath -like '$esc\\*' } | ForEach-Object { $_.ProcessId }`
  )
}

const pids = before ? runningPids(before.dir).split(/\s+/).filter(Boolean) : []
if (pids.length) {
  console.log(`\n正在运行：PID ${pids.join(', ')}`)
  if (DRY) {
    console.log('  --dry-run：不动它')
  } else if (WAIT) {
    // 不主动杀：调用方可能就跑在这个应用里，一杀就把安装命令自己也带走了。
    // 等用户自己关应用（关掉那一刻应用里的会话也会结束），关完接着装。
    console.log('  --wait：不主动结束进程，等你自己关掉 Pi Studio（应用里开着的会话会一起结束）')
    for (let tick = 1; ; tick += 1) {
      const left = runningPids(before?.dir).split(/\s+/).filter(Boolean)
      if (!left.length) break
      if (tick % 15 === 1) console.log(`  还在跑（${left.join(', ')}），等着…`)
      spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 1'], { windowsHide: true })
    }
    console.log('  已退出')
  } else if (!KILL) {
    fail('应用正在运行，装会撞「文件被占用」。确认可以关掉就加 --kill（只结束上面这几个 PID），或者加 --wait 等自己关')
  } else {
    // 先 WM_CLOSE 让它自己退出（有未存的东西还有机会落盘），等不动再强杀同一批 PID
    for (const pid of pids) spawnSync('taskkill', ['/PID', pid], { windowsHide: true })
    let left = pids
    for (let i = 0; i < 20 && left.length; i += 1) {
      left = runningPids(before.dir).split(/\s+/).filter(Boolean)
      if (left.length) spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 1'], { windowsHide: true })
    }
    if (left.length) {
      console.log(`  优雅退出没等来，强杀：${left.join(', ')}`)
      for (const pid of left) spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { windowsHide: true })
    } else {
      console.log('  已退出')
    }
  }
}

if (DRY) {
  console.log('\n--dry-run 结束，什么都没改')
  process.exit(0)
}

// —— 4. 静默安装 ——

console.log('\n安装中…')
// stdio 必须 ignore：electron-builder 的 NSIS 带了 runAfterFinish，装完会自己把 App 拉起来，
// 继承 stdio 的话这条命令会一直等到 App 退出（表现就是「装完了但命令挂住 / aborted」）。
// 所以也不靠它的退出码判成败，改成轮询注册表版本号。
const beforeVersion = before?.version || ''
spawnSync(installer, ['/S'], { windowsHide: true, stdio: 'ignore' })

// —— 5. 核对结果 ——

// 注册表要等安装程序写完，最多等 60 秒
let after = null
for (let i = 0; i < 30; i += 1) {
  after = installed()
  if (after && after.version === wantVersion && after.version !== beforeVersion) break
  spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 2000'], { windowsHide: true })
}
if (!after) fail('装完读不到卸载项，检查一下是不是被安全软件拦了')
if (after.version !== wantVersion) fail(`装完版本是 ${after.version}，期望 ${wantVersion}`)

const exe = path.join(after.dir, 'Pi Studio.exe')
const asar = path.join(after.dir, 'resources', 'app.asar')
console.log(`\n✓ ${after.version}  @ ${after.dir}`)
console.log(`  Pi Studio.exe   ${fs.existsSync(exe) ? fs.statSync(exe).mtime.toLocaleString('zh-CN', { hour12: false }) : '缺失'}`)
console.log(`  app.asar        ${fs.existsSync(asar) ? fs.statSync(asar).mtime.toLocaleString('zh-CN', { hour12: false }) : '缺失'}`)
console.log(`  内嵌手机包      ${bundledApk(asar) || '读不到'}`)

if (LAUNCH && fs.existsSync(exe)) {
  // 必须 spawn + unref：拿 spawnSync 等一个 GUI 进程会把整条命令挂住
  // （上次「装完了但命令 aborted」就是这么来的）
  const child = spawn(exe, [], { detached: true, stdio: 'ignore' })
  child.unref()
  console.log('  已重新打开')
}
console.log('\n配置与会话没动（%APPDATA%\\pi-studio），手机配对记录还在。')
