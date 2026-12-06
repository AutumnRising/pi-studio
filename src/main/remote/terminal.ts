import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, resolve } from 'node:path'
import { piSettingsFile } from '../paths'

/**
 * 手机端的「终端」。
 *
 * 这里没有伪终端（node-pty 是原生模块，装进 Electron 会带来打包与 ABI 的连锁问题），
 * 所以做法是：每条命令单独 spawn 一个 shell 进程，输出流式回传，可随时中止。
 * 换来的是「敲任意命令 + 看实时输出 + Ctrl-C」都能用；代价是全屏程序（vim/top）、
 * 交互式密码输入、提示符这类依赖 TTY 的东西不支持 —— 界面上按命令行来做，不要假装有提示符。
 *
 * cd 单独处理：子进程退出后工作目录就没了，只能由我们记住。
 */

export interface TerminalState {
  cwd: string
  running: boolean
  /** 输出累计长度；手机端带着 since 来取增量 */
  seq: number
  exitCode: number | null
  /** 增量片段（从 since 起） */
  chunk: string
  /** 一次性给全量时用：最近的一段输出，过长会截断 */
  output: string
  shell: string
}

const MAX_BUFFER = 240 * 1024
const MAX_CHUNK = 24 * 1024

export class RemoteTerminal {
  private cwd: string
  private proc: ChildProcess | null = null
  private buffer = ''
  private total = 0
  private exitCode: number | null = null
  private shellPath = ''
  /** 是否已经对齐过项目目录：只在第一次打开终端时对齐，之后听用户的 cd */
  private aligned = false

  constructor(private readonly defaults: { cwd: () => Promise<string> }) {
    this.cwd = homedir()
  }

  /** 首次使用时把 cwd 对齐到当前项目，并读 pi 的 shellPath（Git Bash 之类） */
  private async ensure(): Promise<void> {
    if (!this.shellPath) this.shellPath = resolveShell()
    if (!this.aligned) {
      this.aligned = true
      const project = await this.defaults.cwd().catch(() => '')
      if (project && existsSync(project)) this.cwd = normalize(project)
      return
    }
    if (!existsSync(this.cwd) || !statSync(this.cwd).isDirectory()) {
      this.cwd = (await this.defaults.cwd()) || homedir()
    }
  }

  async state(since?: number): Promise<TerminalState> {
    await this.ensure()
    // buffer 会被裁头，所以累计长度 total 和 buffer 起点不是一回事
    const start = this.total - this.buffer.length
    const wanted =
      typeof since === 'number' && since >= 0 && since <= this.total ? since : Math.max(start, this.total - MAX_CHUNK)
    const idx = Math.max(0, wanted - start)
    const chunk = this.buffer.slice(idx)
    return {
      cwd: this.cwd,
      running: !!this.proc,
      seq: this.total,
      exitCode: this.exitCode,
      chunk: chunk.length > MAX_CHUNK ? chunk.slice(-MAX_CHUNK) : chunk,
      output: this.buffer.length > MAX_CHUNK ? this.buffer.slice(-MAX_CHUNK) : this.buffer,
      shell: this.shellPath
    }
  }

  async run(line: string): Promise<TerminalState> {
    await this.ensure()
    const command = line.trim()
    if (!command) return this.state()
    if (this.proc) throw new Error('上一条命令还在跑，先等它结束或点停止')

    // cd 由我们接管：否则每条命令都是新进程，切目录等于没切
    const cdMatch = /^cd(?:\s+(.*))?$/u.exec(command)
    if (cdMatch) {
      const target = (cdMatch[1] ?? '').trim().replace(/^["']|["']$/gu, '')
      const next = target === '' || target === '~' ? homedir() : isAbsolute(target) ? target : resolve(this.cwd, target)
      if (!existsSync(next) || !statSync(next).isDirectory()) {
        this.exitCode = 1
        this.append(`\n$ ${command}\ncd: 找不到目录 ${target}\n[退出 1]\n`)
        return this.state()
      }
      this.cwd = normalize(next)
      this.exitCode = 0
      this.append(`\n$ ${command}\n${this.cwd}\n`)
      return this.state()
    }

    this.exitCode = null
    this.append(`\n$ ${command}\n`)
    const child = spawn(this.shellPath, ['-lc', command], {
      cwd: this.cwd,
      windowsHide: true,
      env: { ...process.env, TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat' }
    })
    this.proc = child
    child.stdout?.on('data', (data: Buffer) => this.append(decode(data)))
    child.stderr?.on('data', (data: Buffer) => this.append(decode(data)))
    child.on('error', (error) => {
      this.append(`执行失败：${error.message}\n`)
      this.proc = null
    })
    child.on('close', (code) => {
      this.proc = null
      this.exitCode = code
      this.append(`[退出 ${code ?? 0}]\n`)
    })
    return this.state()
  }

  async stop(): Promise<TerminalState> {
    const child = this.proc
    if (!child || child.pid === undefined) return this.state()
    const pid = child.pid
    if (process.platform === 'win32') {
      // Git Bash 会再起一层子进程，必须连树一起杀，否则只死一个壳
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    } else {
      try {
        process.kill(-pid, 'SIGINT')
      } catch {
        child.kill('SIGINT')
      }
    }
    this.append('^C\n')
    return { ...(await this.state()), running: false }
  }

  clear(): void {
    this.buffer = ''
    this.total = 0
    this.exitCode = null
  }

  /** 应用退出前把子进程收掉，别留孤儿 */
  dispose(): void {
    if (!this.proc || this.proc.pid === undefined) return
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { windowsHide: true })
      } else {
        this.proc.kill('SIGKILL')
      }
    } catch {
      // 退出阶段杀不掉就算了，不值得阻断退出
    }
    this.proc = null
  }

  private append(text: string): void {
    if (!text) return
    this.buffer += text
    this.total += text.length
    if (this.buffer.length > MAX_BUFFER) {
      const cut = this.buffer.length - MAX_BUFFER
      this.buffer = this.buffer.slice(cut)
    }
  }
}

function decode(data: Buffer): string {
  return data.toString('utf8')
}

/** 优先用 pi 自己的 shellPath，保证和 bash 工具是同一个环境 */
function resolveShell(): string {
  try {
    const raw = JSON.parse(readFileSync(piSettingsFile(), 'utf8')) as { shellPath?: string }
    if (raw.shellPath && existsSync(raw.shellPath)) return raw.shellPath
  } catch {
    // 没配置就按平台默认
  }
  if (process.platform === 'win32') {
    const gitBash = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
    if (existsSync(gitBash)) return gitBash
    return process.env.ComSpec ?? 'cmd.exe'
  }
  return '/bin/bash'
}
