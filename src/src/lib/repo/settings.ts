import { getDb } from '#/lib/db'
import type { ReminderConfig } from '#/lib/types'

export interface BotConfig {
  userid: number | null
  token: string | null
  name: string
}

const DEFAULT_BOT_NAME = '工时助手'

export function getSetting(key: string): string | null {
  const db = getDb()
  const row = db
    .prepare('SELECT value FROM sys_settings WHERE key = ?')
    .get(key) as { value: string } | undefined
  return row ? row.value : null
}

export function setSetting(key: string, value: string): void {
  const db = getDb()
  db.prepare(
    'INSERT INTO sys_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}

export function getBotConfig(): BotConfig {
  const useridRaw = getSetting('bot_userid')
  const token = getSetting('bot_token')
  const name = getSetting('bot_name') || DEFAULT_BOT_NAME
  const userid = useridRaw ? Number.parseInt(useridRaw, 10) : null
  return {
    userid: userid && Number.isInteger(userid) && userid > 0 ? userid : null,
    token: token && token.trim() ? token.trim() : null,
    name,
  }
}

export function setBotConfig(config: {
  userid: number
  token: string
  name?: string
}): void {
  setSetting('bot_userid', String(config.userid))
  setSetting('bot_token', config.token)
  setSetting('bot_name', config.name || DEFAULT_BOT_NAME)
}

export function getWeeklyCapacity(): number {
  const envRaw = process.env.TIMESHEET_WEEKLY_CAPACITY
  const parsed = envRaw ? Number.parseFloat(envRaw) : 40
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 168) {
    return 40
  }
  return Math.round(parsed * 10) / 10
}

const DEFAULT_REMINDER_CONFIG: ReminderConfig = {
  enabled: false,
  dayOfWeek: 5, // 周五
  time: '17:00',
  minHours: 32,
  lastSentWeek: null,
  lastSentAt: null,
}

export function getReminderConfig(): ReminderConfig {
  const raw = getSetting('reminder_config')
  if (!raw) return { ...DEFAULT_REMINDER_CONFIG }
  try {
    const parsed = JSON.parse(raw) as Partial<ReminderConfig>
    const day = Number(parsed.dayOfWeek)
    const minH = Number(parsed.minHours)
    const timeStr =
      typeof parsed.time === 'string' && /^\d{2}:\d{2}$/.test(parsed.time)
        ? parsed.time
        : DEFAULT_REMINDER_CONFIG.time
    return {
      enabled: Boolean(parsed.enabled),
      dayOfWeek:
        Number.isInteger(day) && day >= 1 && day <= 7
          ? day
          : DEFAULT_REMINDER_CONFIG.dayOfWeek,
      time: timeStr,
      minHours:
        Number.isFinite(minH) && minH >= 0 && minH <= 168
          ? minH
          : DEFAULT_REMINDER_CONFIG.minHours,
      lastSentWeek:
        typeof parsed.lastSentWeek === 'string' ? parsed.lastSentWeek : null,
      lastSentAt:
        typeof parsed.lastSentAt === 'string' ? parsed.lastSentAt : null,
    }
  } catch {
    return { ...DEFAULT_REMINDER_CONFIG }
  }
}

export function saveReminderConfig(
  patch: Partial<ReminderConfig>,
): ReminderConfig {
  const current = getReminderConfig()
  const next: ReminderConfig = {
    ...current,
    ...patch,
  }
  if (!Number.isInteger(next.dayOfWeek) || next.dayOfWeek < 1 || next.dayOfWeek > 7) {
    next.dayOfWeek = 5
  }
  if (!/^\d{2}:\d{2}$/.test(next.time)) {
    next.time = '17:00'
  }
  if (!Number.isFinite(next.minHours) || next.minHours < 0 || next.minHours > 168) {
    next.minHours = 32
  }
  setSetting('reminder_config', JSON.stringify(next))
  return next
}

/** 记录已知活跃用户 ID（用于漏填提醒和管理员角标同步） */
export function recordKnownAdminId(userid: number): void {
  if (!Number.isInteger(userid) || userid <= 0) return
  const raw = getSetting('known_admin_ids')
  let ids: Array<number> = []
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        ids = parsed
          .map((x) => Number(x))
          .filter((n) => Number.isInteger(n) && n > 0)
      }
    } catch {
      ids = []
    }
  }
  if (!ids.includes(userid)) {
    ids.push(userid)
    setSetting('known_admin_ids', JSON.stringify(ids))
  }
}

export function getKnownAdminIds(): Array<number> {
  const raw = getSetting('known_admin_ids')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((x) => Number(x))
      .filter((n) => Number.isInteger(n) && n > 0)
  } catch {
    return []
  }
}
