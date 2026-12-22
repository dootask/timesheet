import crypto from 'node:crypto'

export interface DownloadPayload {
  filename: string
  contentType: string
  content: string
  expiresAt: number
}

const STORE_SYMBOL = Symbol.for('timesheet.downloads.store')

function getStore(): Map<string, DownloadPayload> {
  const g = globalThis as unknown as Record<
    symbol,
    Map<string, DownloadPayload> | undefined
  >
  return (g[STORE_SYMBOL] ??= new Map())
}

function pruneExpired(): void {
  const store = getStore()
  const now = Date.now()
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) {
      store.delete(k)
    }
  }
}

/** 签发 60 秒一次性短链下载令牌 */
export function createShortDownload(
  payload: Omit<DownloadPayload, 'expiresAt'>,
  ttlMs = 60_000,
): string {
  pruneExpired()
  const token = crypto.randomBytes(18).toString('hex')
  getStore().set(token, {
    ...payload,
    expiresAt: Date.now() + ttlMs,
  })
  return token
}

/** 消费一次性下载令牌 */
export function consumeShortDownload(token: string): DownloadPayload | null {
  pruneExpired()
  const store = getStore()
  const item = store.get(token)
  if (!item) return null
  store.delete(token)
  if (item.expiresAt <= Date.now()) return null
  return item
}

function escapeCsvCell(val: string | number | boolean | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val)
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

/** 生成带 UTF-8 BOM 的 CSV 文本（Excel 直接打开中文不乱码） */
export function buildCsv(
  headers: Array<string>,
  rows: Array<Array<string | number | boolean | null | undefined>>,
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ]
  return `\uFEFF${lines.join('\r\n')}`
}
