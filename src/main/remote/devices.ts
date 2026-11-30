import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RemoteDeviceInfo } from '@shared/types'
import { userDataDir } from '../paths'

interface StoredDevice extends RemoteDeviceInfo {
  tokenHash: string
  /** 手机本地生成的稳定标识，用于重新配对时复用同一条记录 */
  clientId?: string
}

interface DeviceFile {
  devices: StoredDevice[]
}

const devicesFile = (): string => join(userDataDir(), 'remote-devices.json')

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function matchesToken(token: string, expected: string): boolean {
  const actual = Buffer.from(hashToken(token), 'hex')
  const target = Buffer.from(expected, 'hex')
  if (actual.length !== target.length) return false
  return timingSafeEqual(actual, target)
}

function sanitizeName(name: string): string {
  const trimmed = name.replace(/[\u0000-\u001f]/gu, '').trim()
  return (trimmed || '未命名设备').slice(0, 40)
}

function sanitizeClientId(clientId: string | undefined): string | undefined {
  const trimmed = String(clientId ?? '').trim()
  if (!trimmed || trimmed.length > 64) return undefined
  return /^[A-Za-z0-9_-]+$/u.test(trimmed) ? trimmed : undefined
}

function publicInfo(device: StoredDevice): RemoteDeviceInfo {
  return {
    id: device.id,
    name: device.name,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt
  }
}

/**
 * 已配对的手机。token 只保存 sha256，明文只在配对成功时返回一次。
 */
export class DeviceStore {
  private devices: StoredDevice[] = []
  private loaded = false
  private lastPersist = 0

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = await readFile(devicesFile(), 'utf8')
      const parsed = JSON.parse(raw) as DeviceFile
      this.devices = Array.isArray(parsed.devices)
        ? parsed.devices.filter((item) => item && typeof item.id === 'string' && typeof item.tokenHash === 'string')
        : []
    } catch {
      this.devices = []
    }
  }

  private async persist(): Promise<void> {
    await mkdir(userDataDir(), { recursive: true })
    const payload: DeviceFile = { devices: this.devices }
    // 设备表是手机能不能连上的唯一凭据：先写临时文件再 rename，
    // 免得进程在写入中途被结束（强退、断电）留下半截 JSON，导致所有手机都要重新配对。
    const file = devicesFile()
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    await rename(tmp, file)
  }

  list(): RemoteDeviceInfo[] {
    return this.devices.map(publicInfo)
  }

  /** 配对成功后返回明文 token，之后无法再取回。同一 clientId 重新配对会复用原记录 */
  async create(name: string, clientId?: string): Promise<{ device: RemoteDeviceInfo; token: string }> {
    await this.load()
    const token = randomBytes(32).toString('base64url')
    const now = Date.now()
    const key = sanitizeClientId(clientId)
    const existing = key ? this.devices.find((device) => device.clientId === key) : undefined
    if (existing) {
      existing.name = sanitizeName(name)
      existing.tokenHash = hashToken(token)
      existing.lastSeenAt = now
      this.lastPersist = now
      await this.persist()
      return { device: publicInfo(existing), token }
    }
    const stored: StoredDevice = {
      id: `dev-${randomBytes(5).toString('hex')}`,
      name: sanitizeName(name),
      clientId: key,
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now
    }
    this.devices.push(stored)
    this.lastPersist = now
    await this.persist()
    return { device: publicInfo(stored), token }
  }

  async verify(token: string, name?: string): Promise<RemoteDeviceInfo | undefined> {
    await this.load()
    if (!token) return undefined
    const found = this.devices.find((device) => matchesToken(token, device.tokenHash))
    if (!found) return undefined
    found.lastSeenAt = Date.now()
    // 手机端每次请求都会带上自己的名字，名字变了就顺手纠正（旧版本存的是 navigator.platform）
    const next = name ? sanitizeName(name) : ''
    if (next && next !== found.name) {
      found.name = next
      await this.persist()
    }
    // 心跳不落盘，避免每 30 秒写一次文件；启动或变更时再持久化
    return publicInfo(found)
  }

  /** 心跳频繁，最多每分钟落盘一次，避免每个请求都写文件 */
  async touch(deviceId: string): Promise<void> {
    const found = this.devices.find((device) => device.id === deviceId)
    if (!found) return
    found.lastSeenAt = Date.now()
    if (Date.now() - this.lastPersist < 60_000) return
    this.lastPersist = Date.now()
    await this.persist()
  }

  async revoke(deviceId: string): Promise<void> {
    await this.load()
    const next = this.devices.filter((device) => device.id !== deviceId)
    if (next.length === this.devices.length) return
    this.devices = next
    await this.persist()
  }

  async revokeAll(): Promise<void> {
    await this.load()
    this.devices = []
    await this.persist()
  }
}
