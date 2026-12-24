import { getDb } from '#/lib/db'
import { getWeekDays, getWeekStart, isValidYmd } from '#/lib/dates'
import { getWeeklyCapacity } from '#/lib/repo/settings'
import type {
  CalendarOverrideKind,
  EffectiveWeekCapacity,
  WorkCalendarOverride,
} from '#/lib/types'

interface DbCalendarRow {
  date: string
  kind: string
  name: string
  hours: number
  created_by: number | null
  updated_at: string
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function mapOverride(r: DbCalendarRow): WorkCalendarOverride {
  return {
    date: r.date,
    kind: r.kind === 'workday' ? 'workday' : 'holiday',
    name: r.name || '',
    hours: round2(Number(r.hours) || 0),
    createdBy: r.created_by !== null ? Number(r.created_by) : null,
    updatedAt: r.updated_at,
  }
}

export function listCalendarOverrides(year?: number): Array<WorkCalendarOverride> {
  const db = getDb()
  const rows = (
    year && Number.isInteger(year) && year >= 2000 && year <= 2100
      ? db
          .prepare(
            'SELECT * FROM work_calendar_overrides WHERE date LIKE ? ORDER BY date ASC',
          )
          .all(`${year}-%`)
      : db
          .prepare('SELECT * FROM work_calendar_overrides ORDER BY date ASC')
          .all()
  ) as Array<DbCalendarRow>
  return rows.map(mapOverride)
}

export function listCalendarOverridesForDates(
  dates: Array<string>,
): Array<WorkCalendarOverride> {
  if (dates.length === 0) return []
  const db = getDb()
  const placeholders = dates.map(() => '?').join(', ')
  const rows = db
    .prepare(
      `SELECT * FROM work_calendar_overrides WHERE date IN (${placeholders}) ORDER BY date ASC`,
    )
    .all(...dates) as Array<DbCalendarRow>
  return rows.map(mapOverride)
}

export function upsertCalendarOverride(input: {
  date: string
  kind: CalendarOverrideKind
  name?: string
  hours?: number
  createdBy?: number | null
}): WorkCalendarOverride {
  const db = getDb()
  const date = input.date.trim()
  if (!isValidYmd(date)) {
    throw new Error('无效的日期格式（需为 YYYY-MM-DD）')
  }
  const kind: CalendarOverrideKind =
    input.kind === 'workday' ? 'workday' : 'holiday'
  const defaultHours = kind === 'workday' ? 8 : 0
  const hours =
    input.hours !== undefined && Number.isFinite(Number(input.hours))
      ? Math.max(0, Math.min(24, round2(Number(input.hours))))
      : defaultHours
  const name = (input.name ?? '').trim() || (kind === 'workday' ? '调休补班' : '法定节假日')
  const nowIso = new Date().toISOString()

  db.prepare(`
    INSERT INTO work_calendar_overrides (date, kind, name, hours, created_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      kind = excluded.kind,
      name = excluded.name,
      hours = excluded.hours,
      created_by = excluded.created_by,
      updated_at = excluded.updated_at
  `).run(date, kind, name, hours, input.createdBy ?? null, nowIso)

  const saved = db
    .prepare('SELECT * FROM work_calendar_overrides WHERE date = ?')
    .get(date) as DbCalendarRow
  return mapOverride(saved)
}

export function deleteCalendarOverride(date: string): boolean {
  const db = getDb()
  const res = db
    .prepare('DELETE FROM work_calendar_overrides WHERE date = ?')
    .run(date.trim())
  return res.changes > 0
}

/** 2026 年常见法定节假日与调休补班示例（幂等导入） */
export const PRESET_2026_HOLIDAYS: Array<{
  date: string
  kind: CalendarOverrideKind
  name: string
  hours: number
}> = [
  { date: '2026-01-01', kind: 'holiday', name: '元旦', hours: 0 },
  { date: '2026-01-02', kind: 'holiday', name: '元旦调休', hours: 0 },
  { date: '2026-01-04', kind: 'workday', name: '元旦补班', hours: 8 },
  { date: '2026-02-16', kind: 'holiday', name: '春节（除夕）', hours: 0 },
  { date: '2026-02-17', kind: 'holiday', name: '春节', hours: 0 },
  { date: '2026-02-18', kind: 'holiday', name: '春节', hours: 0 },
  { date: '2026-02-19', kind: 'holiday', name: '春节', hours: 0 },
  { date: '2026-02-20', kind: 'holiday', name: '春节', hours: 0 },
  { date: '2026-02-14', kind: 'workday', name: '春节补班', hours: 8 },
  { date: '2026-02-28', kind: 'workday', name: '春节补班', hours: 8 },
  { date: '2026-04-06', kind: 'holiday', name: '清明节', hours: 0 },
  { date: '2026-05-01', kind: 'holiday', name: '劳动节', hours: 0 },
  { date: '2026-05-04', kind: 'holiday', name: '劳动节调休', hours: 0 },
  { date: '2026-05-05', kind: 'holiday', name: '劳动节调休', hours: 0 },
  { date: '2026-05-09', kind: 'workday', name: '劳动节补班', hours: 8 },
  { date: '2026-06-19', kind: 'holiday', name: '端午节', hours: 0 },
  { date: '2026-09-25', kind: 'holiday', name: '中秋节', hours: 0 },
  { date: '2026-10-01', kind: 'holiday', name: '国庆节', hours: 0 },
  { date: '2026-10-02', kind: 'holiday', name: '国庆节', hours: 0 },
  { date: '2026-10-05', kind: 'holiday', name: '国庆节调休', hours: 0 },
  { date: '2026-10-06', kind: 'holiday', name: '国庆节调休', hours: 0 },
  { date: '2026-10-07', kind: 'holiday', name: '国庆节调休', hours: 0 },
  { date: '2026-09-20', kind: 'workday', name: '国庆补班', hours: 8 },
  { date: '2026-10-10', kind: 'workday', name: '国庆补班', hours: 8 },
]

export function importPreset2026Calendar(createdBy?: number | null): {
  inserted: number
  total: number
} {
  const db = getDb()
  const nowIso = new Date().toISOString()
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO work_calendar_overrides (date, kind, name, hours, created_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  let inserted = 0
  const tx = db.transaction(() => {
    for (const item of PRESET_2026_HOLIDAYS) {
      const res = stmt.run(
        item.date,
        item.kind,
        item.name,
        item.hours,
        createdBy ?? null,
        nowIso,
      )
      inserted += res.changes
    }
  })
  tx()
  return { inserted, total: PRESET_2026_HOLIDAYS.length }
}

/**
 * 纯函数：根据自然周 7 天与日历覆盖项精确折算有效周工时容量。
 * - 周一~周五默认计 baseWeeklyCapacity / 5（如 40h -> 8h/天），周六/周日默认计 0h
 * - 命中 work_calendar_overrides 时按覆盖小时数（holiday=0h / workday=8h）替换当日容量
 */
export function calculateEffectiveWeeklyCapacity(params: {
  weekStart: string
  baseWeeklyCapacity: number
  overrides: Array<WorkCalendarOverride>
}): EffectiveWeekCapacity {
  const weekStart = getWeekStart(params.weekStart)
  const weekDays = getWeekDays(weekStart)
  const baseWeeklyCapacity = Math.max(0, round2(params.baseWeeklyCapacity))
  const dailyStd = round2(baseWeeklyCapacity / 5)

  const overrideMap = new Map<string, WorkCalendarOverride>()
  for (const ov of params.overrides) {
    overrideMap.set(ov.date, ov)
  }

  let effective = 0
  let holidayCount = 0
  let makeupWorkdayCount = 0
  const matched: Array<WorkCalendarOverride> = []

  for (let i = 0; i < weekDays.length; i++) {
    const ymd = weekDays[i]
    const isWeekday = i < 5 // 0..4 = Mon..Fri, 5..6 = Sat..Sun
    const ov = overrideMap.get(ymd)
    if (ov) {
      matched.push(ov)
      effective += ov.hours
      if (ov.kind === 'holiday') {
        holidayCount += 1
      } else if (ov.kind === 'workday') {
        makeupWorkdayCount += 1
      }
    } else if (isWeekday) {
      effective += dailyStd
    }
  }

  return {
    baseWeeklyCapacity,
    effectiveWeeklyCapacity: round2(effective),
    holidayCount,
    makeupWorkdayCount,
    overrides: matched,
  }
}

export function getEffectiveWeeklyCapacity(
  weekStartInput: string,
  baseCapacityOverride?: number,
): EffectiveWeekCapacity {
  const weekStart = getWeekStart(weekStartInput)
  const weekDays = getWeekDays(weekStart)
  const baseWeeklyCapacity =
    baseCapacityOverride !== undefined
      ? baseCapacityOverride
      : getWeeklyCapacity()
  const overrides = listCalendarOverridesForDates(weekDays)
  return calculateEffectiveWeeklyCapacity({
    weekStart,
    baseWeeklyCapacity,
    overrides,
  })
}
