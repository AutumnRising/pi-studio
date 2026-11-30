import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { DirEntry, FileContent } from '@shared/types'
import { assertInside } from './paths'

const MAX_READ = 2 * 1024 * 1024

export async function listDir(path: string): Promise<DirEntry[]> {
  const abs = resolve(path)
  const entries = await readdir(abs, { withFileTypes: true })
  const out: DirEntry[] = []
  for (const entry of entries.slice(0, 800)) {
    const full = join(abs, entry.name)
    try {
      const s = await stat(full)
      out.push({
        name: entry.name,
        path: full,
        isDir: entry.isDirectory() || s.isDirectory(),
        size: s.size,
        mtime: s.mtimeMs
      })
    } catch {
      // broken link or permission denied
    }
  }
  return out.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
  })
}

export async function readTextFile(path: string, root?: string): Promise<FileContent> {
  const abs = resolve(path)
  if (root) assertInside(abs, root)
  const s = await stat(abs)
  if (!s.isFile()) throw new Error('不是文件')
  if (s.size > MAX_READ) {
    const raw = await readFile(abs, { encoding: 'utf8' })
    return { path: abs, content: raw.slice(0, MAX_READ), binary: false, truncated: true, size: s.size }
  }
  const buffer = await readFile(abs)
  const sample = buffer.subarray(0, 8000)
  if (sample.includes(0)) {
    return { path: abs, content: '', binary: true, truncated: false, size: s.size }
  }
  return { path: abs, content: buffer.toString('utf8'), binary: false, truncated: false, size: s.size }
}

export async function writeTextFile(path: string, content: string, root?: string): Promise<void> {
  const abs = resolve(path)
  if (root) assertInside(abs, root)
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, content, 'utf8')
}
