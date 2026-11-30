import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EnhancePromptRequest, EnhancePromptResult } from '@shared/types'
import { resolvePiExecutable } from './piManager'

/** 增强提示词的系统提示：只做改写，不做问答 */
const SYSTEM_PROMPT = `你是提示词增强助手。用户会给你一段草稿，你要把它改写成更清晰、具体、可执行的提示词。

改写要求：
1. 保留原始意图、语言和所有事实性信息；不要臆造不存在的背景、文件、数据或结论。
2. 补足执行所需的信息：目标、上下文、约束条件、期望输出格式与验收标准。信息不足时用通用的合理表述，不要反问。
3. 若草稿包含代码、命令、报错日志或路径，保持原样，不要改动。
4. 结构清晰：短草稿可用一段话；复杂草稿用分点或小标题。
5. 只输出改写后的提示词正文。不要解释改写思路，不要添加“增强后：”之类前缀，不要用代码块包裹整段内容。
6. 篇幅控制在原草稿的 1.5 到 3 倍，避免空话和重复。`

const MAX_INPUT = 20_000
const TIMEOUT = 90_000

interface RunResult {
  stdout: string
  stderr: string
  code: number | null
}

function quoteCmd(value: string): string {
  return `"${value.replace(/"/gu, '""')}"`
}

/** 以一次性子进程运行 pi，草稿通过 stdin 传入（避免 Windows 命令行转义问题） */
async function runPi(command: string, args: string[], input: string, cwd?: string): Promise<RunResult> {
  const resolved = await resolvePiExecutable(command)
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' }
  let file = resolved
  let argv = args
  let verbatim = false

  if (/\.(js|mjs|cjs)$/iu.test(resolved)) {
    file = process.execPath
    argv = [resolved, ...args]
    env.ELECTRON_RUN_AS_NODE = '1'
  } else if (process.platform === 'win32' && /\.(cmd|bat)$/iu.test(resolved)) {
    file = process.env.ComSpec || 'cmd.exe'
    argv = ['/d', '/s', '/c', `"${[resolved, ...args].map(quoteCmd).join(' ')}"`]
    verbatim = true
  }

  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(file, argv, {
      cwd: cwd && existsSync(cwd) ? cwd : undefined,
      env,
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    const timer = setTimeout(() => {
      finish(() => {
        if (process.platform === 'win32' && child.pid) {
          spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `taskkill /pid ${child.pid} /t /f`], {
            windowsHide: true
          })
        } else {
          child.kill('SIGKILL')
        }
        reject(new Error(`增强超时（${Math.round(TIMEOUT / 1000)} 秒），请检查模型是否在线`))
      })
    }, TIMEOUT)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 400_000) stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 40_000) stderr += String(chunk)
    })
    child.on('error', (error) => finish(() => reject(error)))
    child.on('close', (code) => finish(() => resolve({ stdout, stderr, code })))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(input, 'utf8')
  })
}

/** 去掉模型偶尔附加的代码围栏与“增强后：”前缀 */
function cleanOutput(raw: string): string {
  let out = raw.replace(/\r\n/gu, '\n').trim()
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/u.exec(out)
  if (fence) out = fence[1].trim()
  out = out.replace(/^(?:增强后(?:的)?提示词|优化后(?:的)?提示词)[:：]\s*/u, '')
  return out.trim()
}

function lastError(stderr: string, stdout: string): string {
  const source = `${stderr}\n${stdout}`.trim()
  if (!source) return 'pi 没有返回内容'
  if (/ECONNREFUSED|ECONNRESET|fetch failed|Connection refused/iu.test(source)) {
    return '连接模型服务失败：本地模型可能未启动，请先在模型配置页启动后再试'
  }
  if (/No models available/iu.test(source)) return '当前没有可用模型，请检查模型配置'
  if (/\b401\b|Unauthorized|invalid api key/iu.test(source)) return '模型鉴权失败，请检查 API 密钥'
  const lines = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.slice(-3).join(' ').slice(0, 300)
}

function readableError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
    return '找不到 pi 命令，请在设置里确认 pi 路径'
  }
  return error.message
}

/**
 * 用当前模型把草稿改写为更完整的提示词。
 * 走 pi 的一次性 print 模式：禁用工具、扩展、技能、MCP 与上下文文件，只做一次纯文本补全。
 */
export async function enhancePrompt(piCommand: string, request: EnhancePromptRequest): Promise<EnhancePromptResult> {
  const text = (request.text ?? '').trim()
  if (!text) return { ok: false, error: '输入框是空的，先写下草稿再增强' }
  if (text.length > MAX_INPUT) return { ok: false, error: `草稿太长（${text.length} 字），请分段增强` }

  let dir = ''
  try {
    dir = await mkdtemp(join(tmpdir(), 'pi-studio-enhance-'))
    const systemFile = join(dir, 'system.md')
    await writeFile(systemFile, SYSTEM_PROMPT, 'utf8')

    const args = [
      '-p',
      '--no-session',
      '--no-tools',
      '--no-extensions',
      '--no-skills',
      '--no-mcp',
      '--no-context-files',
      '--no-prompt-templates',
      '--thinking',
      'off',
      '--system-prompt',
      systemFile
    ]
    if (request.model?.trim()) args.push('--model', request.model.trim())

    const result = await runPi(piCommand, args, text, request.cwd)
    const out = cleanOutput(result.stdout)
    if (!out) {
      return { ok: false, error: result.stderr.trim() ? lastError(result.stderr, result.stdout) : '模型没有返回内容，请重试' }
    }
    return { ok: true, text: out }
  } catch (error) {
    return { ok: false, error: readableError(error) }
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
