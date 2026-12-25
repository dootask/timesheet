import crypto from 'node:crypto'

export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export interface DownloadPayload {
  filename: string
  contentType: string
  content: string | Uint8Array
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

function escapeCsvCell(
  val: string | number | boolean | null | undefined,
): string {
  const s = val === null || val === undefined ? '' : String(val)
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

/** 生成带 UTF-8 BOM 的 CSV 文本（兼容 ?format=csv） */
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

export interface WorkbookSheetSpec {
  name: string
  headers: Array<string>
  rows: Array<Array<string | number | boolean | null | undefined>>
}

function displayWidth(val: unknown): number {
  const s = val === null || val === undefined ? '' : String(val)
  let width = 0
  for (let i = 0; i < s.length; i++) {
    width += s.charCodeAt(i) > 255 ? 2 : 1
  }
  return width
}

/**
 * 动态加载 SheetJS 生成真正的 .xlsx 二进制工作簿（PK Zip 头 + 自动列宽 !cols）。
 */
export async function buildXlsxWorkbook(
  sheets: Array<WorkbookSheetSpec>,
): Promise<Uint8Array> {
  const mod = (await import('xlsx')) as unknown as Record<string, unknown>
  const XLSX = (mod.default ?? mod) as typeof import('xlsx')
  const wb = XLSX.utils.book_new()

  for (const sheet of sheets) {
    const aoa: Array<Array<string | number | boolean>> = [
      sheet.headers,
      ...sheet.rows.map((r) =>
        r.map((cell) => (cell === null || cell === undefined ? '' : cell)),
      ),
    ]
    const ws = XLSX.utils.aoa_to_sheet(aoa)

    // 按表头与各行最大显示宽度自动计算列宽（中文双倍宽度）
    const colCount = sheet.headers.length
    const cols: Array<{ wch: number }> = []
    for (let c = 0; c < colCount; c++) {
      let maxW = displayWidth(sheet.headers[c])
      for (const r of sheet.rows) {
        const w = displayWidth(r[c])
        if (w > maxW) maxW = w
      }
      cols.push({ wch: Math.min(44, Math.max(10, maxW + 3)) })
    }
    ws['!cols'] = cols

    // Excel 工作表名称最长 31 字符且不可含 \ / ? * [ ] :
    const safeName = sheet.name.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet'
    XLSX.utils.book_append_sheet(wb, ws, safeName)
  }

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  return new Uint8Array(buf)
}
