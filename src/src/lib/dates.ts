/**
 * 自然周（周一 ~ 周日）与日期计算工具。
 * 所有日期字符串均为 YYYY-MM-DD（本地时区，配合容器 TZ=PRC）。
 */

export function formatDateYmd(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function parseDateYmd(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim())
  if (!m) {
    return new Date(NaN)
  }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0)
}

export function isValidYmd(ymd: string): boolean {
  const d = parseDateYmd(ymd)
  return !Number.isNaN(d.getTime()) && formatDateYmd(d) === ymd.trim()
}

export function todayYmd(now: Date = new Date()): string {
  return formatDateYmd(now)
}

/** 获取某个日期所在自然周的周一 YYYY-MM-DD */
export function getWeekStart(dateOrYmd: Date | string = new Date()): string {
  const d =
    typeof dateOrYmd === 'string'
      ? parseDateYmd(dateOrYmd)
      : new Date(
          dateOrYmd.getFullYear(),
          dateOrYmd.getMonth(),
          dateOrYmd.getDate(),
          12,
          0,
          0,
          0,
        )
  if (Number.isNaN(d.getTime())) {
    return getWeekStart(new Date())
  }
  // JS getDay(): 0=Sun, 1=Mon, ..., 6=Sat -> offset to Monday
  const day = d.getDay()
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  return formatDateYmd(d)
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = parseDateYmd(ymd)
  if (Number.isNaN(d.getTime())) return ymd
  d.setDate(d.getDate() + days)
  return formatDateYmd(d)
}

export function getWeekDays(weekStartYmd: string): Array<string> {
  const monday = getWeekStart(weekStartYmd)
  return Array.from({ length: 7 }, (_, i) => addDaysYmd(monday, i))
}

export function getWeekEnd(weekStartYmd: string): string {
  return addDaysYmd(getWeekStart(weekStartYmd), 6)
}

export function getMonthRange(now: Date = new Date()): {
  start: string
  end: string
} {
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0, 0)
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 12, 0, 0, 0)
  return { start: formatDateYmd(start), end: formatDateYmd(end) }
}

export function getLast30DaysRange(now: Date = new Date()): {
  start: string
  end: string
} {
  const end = formatDateYmd(now)
  const start = addDaysYmd(end, -29)
  return { start, end }
}

/** 将工时数值规整为 2 位小数，限制在 [0, 24] */
export function roundHours(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0
  return Math.round(Math.min(24, hours) * 100) / 100
}

/** 将计时器秒数换算为小时，按 0.25h（15分钟）向上/就近取整，最少 0.25h */
export function secondsToBillableHours(elapsedSeconds: number): number {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0) return 0.25
  const rawHours = elapsedSeconds / 3600
  const quarters = Math.max(1, Math.round(rawHours * 4))
  return Math.min(24, quarters * 0.25)
}

/** 获取当前本地时间的 ISO 星期几（1=周一 ... 7=周日）和 HH:mm */
export function getLocalDayAndTime(now: Date = new Date()): {
  dayOfWeek: number
  time: string
} {
  const jsDay = now.getDay()
  const dayOfWeek = jsDay === 0 ? 7 : jsDay
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return { dayOfWeek, time: `${hh}:${mm}` }
}
