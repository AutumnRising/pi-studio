/** baseUrl 是否指向本机 / 局域网（这类地址探测成本低，可以常驻轮询或随手检查） */
export function isLocalEndpoint(baseUrl?: string): boolean {
  if (!baseUrl?.trim()) return false
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/gu, '').toLowerCase()
    if (host === 'localhost' || host === '::1' || host === 'host.docker.internal') return true
    if (host.startsWith('127.') || host === '0.0.0.0') return true
    if (host.endsWith('.local')) return true
    if (host.startsWith('192.168.') || host.startsWith('10.')) return true
    const cgnat = host.match(/^172\.(\d+)\./u)
    if (cgnat && Number(cgnat[1]) >= 16 && Number(cgnat[1]) <= 31) return true
    return false
  } catch {
    return false
  }
}
