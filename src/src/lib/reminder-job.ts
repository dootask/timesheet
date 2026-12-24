import { getLocalDayAndTime, getWeekStart } from '#/lib/dates'
import { buildOpenAppCard, notifyUser } from '#/lib/dootask-server'
import { getEffectiveWeeklyCapacity } from '#/lib/repo/calendar'
import { getReminderConfig, saveReminderConfig } from '#/lib/repo/settings'
import { findMembersNeedingReminder } from '#/lib/repo/timesheet'

export interface ReminderRunResult {
  due: boolean
  weekStart: string
  targeted: number
  sent: number
  effectiveMinHours?: number
  skippedReason?: string
}

/** 按当周有效容量比例折算最低工时提醒阈值 */
export function scaleMinHoursForWeek(
  baseMinHours: number,
  effectiveCapacity: number,
  baseCapacity: number,
): number {
  if (effectiveCapacity <= 0 || baseCapacity <= 0) return 0
  return (
    Math.round(((baseMinHours * effectiveCapacity) / baseCapacity) * 100) / 100
  )
}

/**
 * 每分钟由 Nitro scheduledTasks 调用，检查是否到达配置的每周漏填提醒时刻。
 * 同一自然周内最多自动发送一次（记录 lastSentWeek 幂等防重复）。
 */
export async function runReminderCheck(
  now: Date = new Date(),
): Promise<ReminderRunResult> {
  const cfg = getReminderConfig()
  const weekStart = getWeekStart(now)

  if (!cfg.enabled) {
    return {
      due: false,
      weekStart,
      targeted: 0,
      sent: 0,
      skippedReason: 'disabled',
    }
  }

  if (cfg.lastSentWeek === weekStart) {
    return {
      due: false,
      weekStart,
      targeted: 0,
      sent: 0,
      skippedReason: 'already_sent_this_week',
    }
  }

  const { dayOfWeek, time } = getLocalDayAndTime(now)
  if (dayOfWeek !== cfg.dayOfWeek || time !== cfg.time) {
    return {
      due: false,
      weekStart,
      targeted: 0,
      sent: 0,
      skippedReason: 'not_scheduled_time',
    }
  }

  // 整周全休（如春节长假 effectiveWeeklyCapacity === 0）自动跳过提醒
  const cal = getEffectiveWeeklyCapacity(weekStart)
  if (cal.effectiveWeeklyCapacity <= 0) {
    return {
      due: false,
      weekStart,
      targeted: 0,
      sent: 0,
      effectiveMinHours: 0,
      skippedReason: 'holiday_week',
    }
  }

  const effectiveMinHours = scaleMinHoursForWeek(
    cfg.minHours,
    cal.effectiveWeeklyCapacity,
    cal.baseWeeklyCapacity,
  )

  const members = findMembersNeedingReminder(weekStart, effectiveMinHours)
  let sent = 0

  for (const m of members) {
    const statusText =
      m.status === 'missing'
        ? '本周尚未填写工时'
        : m.status === 'rejected'
          ? `本周工时已被驳回（当前 ${m.loggedHours} 小时）`
          : m.status === 'draft'
            ? `本周工时仍为草稿（当前 ${m.loggedHours} 小时）`
            : `本周已填 ${m.loggedHours} 小时，低于提醒阈值 ${effectiveMinHours} 小时`

    const text = [
      `**【工时提醒】请及时填报并提交本周工时**`,
      `- **所属周次**：${weekStart} 所在周`,
      `- **当前状态**：${statusText}`,
      '',
      buildOpenAppCard(
        { tab: 'timesheet', week: weekStart },
        '立即填报本周工时',
      ),
    ].join('\n')

    const ok = await notifyUser(m.userid, text, null)
    if (ok) sent += 1
  }

  saveReminderConfig({
    lastSentWeek: weekStart,
    lastSentAt: now.toISOString(),
  })

  return {
    due: true,
    weekStart,
    targeted: members.length,
    sent,
    effectiveMinHours,
  }
}

/** 向当前管理员立即发送一条测试漏填提醒 */
export async function sendTestReminder(params: {
  userid: number
  operatorToken: string | null
}): Promise<boolean> {
  const cfg = getReminderConfig()
  const weekStart = getWeekStart(new Date())
  const text = [
    `**【工时提醒】这是一条定时漏填提醒测试消息**`,
    `- **所属周次**：${weekStart} 所在周`,
    `- **提醒规则**：每周${['', '一', '二', '三', '四', '五', '六', '日'][cfg.dayOfWeek] || '五'} ${cfg.time}，低于 ${cfg.minHours} 小时或未提交时触发`,
    '',
    buildOpenAppCard(
      { tab: 'timesheet', week: weekStart },
      '前往工时工作台',
    ),
  ].join('\n')

  return notifyUser(params.userid, text, params.operatorToken)
}
