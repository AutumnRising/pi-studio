import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { WebContents } from 'electron'

interface TermSession {
  child: ChildProcessWithoutNullStreams
  shell: string
  buffer: string
}

export class TerminalManager {
  private sessions = new Map<string, TermSession>()
  private contents: () => WebContents | null

  constructor(contents: () => WebContents | null) {
    this.contents = contents
  }

  private emit(channel: string, payload: unknown): void {
    const wc = this.contents()
    if (wc && !wc.isDestroyed()) wc.send(channel, payload)
  }

  create(id: string, cwd: string): { shell: string } {
    this.kill(id)
    const isWin = process.platform === 'win32'
    const shell = isWin ? process.env.ComSpec || 'cmd.exe' : process.env.SHELL || '/bin/bash'
    const child = isWin
      ? spawn(shell, ['/Q', '/K'], { cwd, windowsHide: true, env: { ...process.env, NO_COLOR: '1' } })
      : spawn(shell, ['-l'], { cwd, env: { ...process.env, NO_COLOR: '1', TERM: 'xterm-256color' } })
    const session: TermSession = { child, shell, buffer: '' }
    this.sessions.set(id, session)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.emit('terminal:data', { id, data: chunk }))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => this.emit('terminal:data', { id, data: chunk }))
    child.on('exit', (code) => {
      this.sessions.delete(id)
      this.emit('terminal:exit', { id, code })
    })
    child.on('error', (error) => {
      this.emit('terminal:data', { id, data: `\r\n[terminal] ${error.message}\r\n` })
    })
    if (isWin) {
      child.stdin.write('chcp 65001 >nul\r\n')
    }
    return { shell }
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    try {
      session.child.stdin.write(data)
    } catch {
      // process exited between checks
    }
  }

  kill(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    try {
      session.child.kill()
    } catch {
      // ignore
    }
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id)
  }
}
