import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import {
  addDaysYmd,
  getWeekDays,
  getWeekEnd,
  getWeekStart,
  roundHours,
  secondsToBillableHours,
  todayYmd,
} from '#/lib/dates'
import { getWeeklyCapacity } from '#/lib/repo/settings'
import type {
  ApprovalItem,
  AuthUser,
  MemberWorkload,
  ProjectReportItem,
  RunningTimer,
  TimeEntry,
  TimesheetRecord,
  TimesheetRow,
  TimesheetStatus,
  WeeklyTimesheetResponse,
  WorkloadStatus,
} from '#/lib/types'

interface DbTimesheetRow {
  id: string
  userid: number
  user_name: string
  user_avatar: string
  week_start: string
  status: string
  submitted_at: string | null
  reviewed_by: number | null
  reviewer_name: string | null
  reviewed_at: string | null
  reject_reason: string
  created_at: string
  updated_at: string
}

interface DbEntryRow {
  id: string
  timesheet_id: string
  userid: number
  project_id: number
  project_name: string
  task_id: number
  task_name: string
  work_date: string
  hours: number
  billable: number
  note: string
  created_at: string
  updated_at: string
}

interface DbTimerRow {
  userid: number
  project_id: number
  project_name: string
  task_id: number
  task_name: string
  note: string
  billable: number
  started_at: string
  updated_at: string
}

function mapTimesheet(r: DbTimesheetRow): TimesheetRecord {
  return {
    id: r.id,
    userid: Number(r.userid),
    userName: r.user_name,
    userAvatar: r.user_avatar,
    weekStart: r.week_start,
    status: r.status as TimesheetStatus,
    submittedAt: r.submitted_at,
    reviewedBy: r.reviewed_by !== null ? Number(r.reviewed_by) : null,
    reviewerName: r.reviewer_name,
    reviewedAt: r.reviewed_at,
    rejectReason: r.reject_reason || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

function mapEntry(r: DbEntryRow): TimeEntry {
  return {
    id: r.id,
    timesheetId: r.timesheet_id,
    userid: Number(r.userid),
    projectId: Number(r.project_id),
    projectName: r.project_name,
    taskId: Number(r.task_id),
    taskName: r.task_name,
    workDate: r.work_date,
    hours: roundHours(Number(r.hours)),
    billable: Boolean(r.billable),
    note: r.note || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

function mapTimer(r: DbTimerRow): RunningTimer {
  return {
    userid: Number(r.userid),
    projectId: Number(r.project_id),
    projectName: r.project_name,
    taskId: Number(r.task_id),
    taskName: r.task_name,
    note: r.note || '',
    billable: Boolean(r.billable),
    startedAt: r.started_at,
    updatedAt: r.updated_at,
  }
}

export function makeRowKey(
  projectId: number,
  projectName: string,
  taskId: number,
  taskName: string,
): string {
  return `${projectId}::${projectName.trim()}::${taskId}::${taskName.trim()}`
}

export function isTimesheetLocked(status: TimesheetStatus): boolean {
  return status === 'submitted' || status === 'approved'
}

export function classifyWorkload(utilizationPct: number): WorkloadStatus {
  if (utilizationPct > 100) return 'overloaded'
  if (utilizationPct >= 90) return 'saturated'
  if (utilizationPct < 60) return 'low'
  return 'normal'
}

/** 确保某用户某周的 timesheet 记录存在，并顺带同步最新的昵称与头像 */
export function ensureTimesheet(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  weekStartInput: string,
): TimesheetRecord {
  const db = getDb()
  const weekStart = getWeekStart(weekStartInput)
  const existing = db
    .prepare('SELECT * FROM timesheets WHERE userid = ? AND week_start = ?')
    .get(user.userid, weekStart) as DbTimesheetRow | undefined

  const nowIso = new Date().toISOString()
  if (existing) {
    const nextName = user.nickname?.trim() || existing.user_name
    const nextAvatar = user.avatar ?? existing.user_avatar
    if (nextName !== existing.user_name || nextAvatar !== existing.user_avatar) {
      db.prepare(
        'UPDATE timesheets SET user_name = ?, user_avatar = ? WHERE id = ?',
      ).run(nextName, nextAvatar, existing.id)
      existing.user_name = nextName
      existing.user_avatar = nextAvatar
    }
    return mapTimesheet(existing)
  }

  const id = `ts_${user.userid}_${weekStart}`
  db.prepare(`
    INSERT INTO timesheets (
      id, userid, user_name, user_avatar, week_start, status,
      submitted_at, reviewed_by, reviewer_name, reviewed_at, reject_reason,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'draft', NULL, NULL, NULL, NULL, '', ?, ?)
  `).run(
    id,
    user.userid,
    user.nickname?.trim() || `用户#${user.userid}`,
    user.avatar || '',
    weekStart,
    nowIso,
    nowIso,
  )

  const created = db
    .prepare('SELECT * FROM timesheets WHERE id = ?')
    .get(id) as DbTimesheetRow
  return mapTimesheet(created)
}

export function getTimesheetById(id: string): TimesheetRecord | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM timesheets WHERE id = ?')
    .get(id) as DbTimesheetRow | undefined
  return row ? mapTimesheet(row) : null
}

export function listEntriesForTimesheet(timesheetId: string): Array<TimeEntry> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM time_entries WHERE timesheet_id = ? ORDER BY project_name ASC, task_name ASC, work_date ASC, created_at ASC',
    )
    .all(timesheetId) as Array<DbEntryRow>
  return rows.map(mapEntry)
}

export function buildWeeklyTimesheetResponse(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  weekInput?: string,
): WeeklyTimesheetResponse {
  const weekStart = getWeekStart(weekInput || todayYmd())
  const weekDays = getWeekDays(weekStart)
  const timesheet = ensureTimesheet(user, weekStart)
  const entries = listEntriesForTimesheet(timesheet.id)
  const weeklyCapacity = getWeeklyCapacity()

  const dailyTotals: Record<string, number> = {}
  for (const d of weekDays) dailyTotals[d] = 0

  const rowMap = new Map<string, TimesheetRow>()
  let totalHours = 0
  let billableHours = 0

  for (const e of entries) {
    const key = makeRowKey(e.projectId, e.projectName, e.taskId, e.taskName)
    let row = rowMap.get(key)
    if (!row) {
      row = {
        rowKey: key,
        projectId: e.projectId,
        projectName: e.projectName,
        taskId: e.taskId,
        taskName: e.taskName,
        billable: e.billable,
        days: {},
        totalHours: 0,
      }
      rowMap.set(key, row)
    }
    row.days[e.workDate] = {
      id: e.id,
      hours: e.hours,
      note: e.note,
      billable: e.billable,
    }
    row.totalHours = Math.round((row.totalHours + e.hours) * 100) / 100
    if (e.workDate in dailyTotals) {
      dailyTotals[e.workDate] =
        Math.round((dailyTotals[e.workDate] + e.hours) * 100) / 100
    }
    totalHours = Math.round((totalHours + e.hours) * 100) / 100
    if (e.billable) {
      billableHours = Math.round((billableHours + e.hours) * 100) / 100
    }
  }

  return {
    timesheet,
    weekStart,
    weekEnd: getWeekEnd(weekStart),
    weekDays,
    entries,
    rows: Array.from(rowMap.values()),
    dailyTotals,
    totalHours,
    billableHours,
    weeklyCapacity,
    locked: isTimesheetLocked(timesheet.status),
  }
}

/** 写入或更新某单元格工时（hours === 0 且 note 为空时可保留占位行或清零） */
export function upsertTimeEntry(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  input: {
    weekStart?: string
    projectId: number
    projectName: string
    taskId: number
    taskName: string
    workDate: string
    hours: number
    billable?: boolean
    note?: string
    keepZeroRow?: boolean
  },
): TimeEntry | null {
  const db = getDb()
  const weekStart = getWeekStart(input.weekStart || input.workDate)
  const timesheet = ensureTimesheet(user, weekStart)

  if (isTimesheetLocked(timesheet.status)) {
    throw new Error('本周工时已提交或已通过，当前锁定不可编辑')
  }

  const projectName = input.projectName.trim() || '未归类项目'
  const taskName = input.taskName.trim() || '常规工作'
  const hours = roundHours(input.hours)
  const billable = input.billable !== undefined ? (input.billable ? 1 : 0) : 1
  const note = (input.note ?? '').trim()
  const nowIso = new Date().toISOString()

  const existing = db
    .prepare(`
      SELECT * FROM time_entries
      WHERE timesheet_id = ?
        AND project_id = ?
        AND project_name = ?
        AND task_id = ?
        AND task_name = ?
        AND work_date = ?
      LIMIT 1
    `)
    .get(
      timesheet.id,
      input.projectId,
      projectName,
      input.taskId,
      taskName,
      input.workDate,
    ) as DbEntryRow | undefined

  if (existing) {
    if (hours === 0 && !note && !input.keepZeroRow) {
      // 检查同行是否还有其他天的记录，如果没有，保留一条 0h 记录避免整行消失；否则删除该天记录
      const siblingCount = (
        db
          .prepare(`
            SELECT COUNT(*) AS cnt FROM time_entries
            WHERE timesheet_id = ?
              AND project_id = ?
              AND project_name = ?
              AND task_id = ?
              AND task_name = ?
              AND id != ?
          `)
          .get(
            timesheet.id,
            input.projectId,
            projectName,
            input.taskId,
            taskName,
            existing.id,
          ) as { cnt: number }
      ).cnt

      if (siblingCount > 0) {
        db.prepare('DELETE FROM time_entries WHERE id = ?').run(existing.id)
        db.prepare('UPDATE timesheets SET updated_at = ? WHERE id = ?').run(
          nowIso,
          timesheet.id,
        )
        return null
      }
    }

    db.prepare(`
      UPDATE time_entries
      SET hours = ?, billable = ?, note = ?, updated_at = ?
      WHERE id = ?
    `).run(hours, billable, note, nowIso, existing.id)

    db.prepare('UPDATE timesheets SET updated_at = ? WHERE id = ?').run(
      nowIso,
      timesheet.id,
    )

    const updated = db
      .prepare('SELECT * FROM time_entries WHERE id = ?')
      .get(existing.id) as DbEntryRow
    return mapEntry(updated)
  }

  const id = `te_${crypto.randomBytes(6).toString('hex')}`
  db.prepare(`
    INSERT INTO time_entries (
      id, timesheet_id, userid, project_id, project_name,
      task_id, task_name, work_date, hours, billable, note,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    timesheet.id,
    user.userid,
    input.projectId,
    projectName,
    input.taskId,
    taskName,
    input.workDate,
    hours,
    billable,
    note,
    nowIso,
    nowIso,
  )

  db.prepare('UPDATE timesheets SET updated_at = ? WHERE id = ?').run(
    nowIso,
    timesheet.id,
  )

  const created = db
    .prepare('SELECT * FROM time_entries WHERE id = ?')
    .get(id) as DbEntryRow
  return mapEntry(created)
}

/** 删除周工时中的一整行（该项目+任务在该周的所有记录） */
export function deleteTimesheetRow(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  input: {
    weekStart: string
    projectId: number
    projectName: string
    taskId: number
    taskName: string
  },
): number {
  const db = getDb()
  const weekStart = getWeekStart(input.weekStart)
  const timesheet = ensureTimesheet(user, weekStart)
  if (isTimesheetLocked(timesheet.status)) {
    throw new Error('本周工时已锁定，无法删除工时行')
  }

  const res = db
    .prepare(`
      DELETE FROM time_entries
      WHERE timesheet_id = ?
        AND project_id = ?
        AND project_name = ?
        AND task_id = ?
        AND task_name = ?
    `)
    .run(
      timesheet.id,
      input.projectId,
      input.projectName.trim(),
      input.taskId,
      input.taskName.trim(),
    )

  db.prepare('UPDATE timesheets SET updated_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    timesheet.id,
  )
  return res.changes
}

/** 复制上一周的项目+任务排期行结构（工时置为 0，挂在周一占位） */
export function copyPreviousWeekRows(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  targetWeekInput: string,
): { copiedCount: number } {
  const db = getDb()
  const targetWeek = getWeekStart(targetWeekInput)
  const prevWeek = addDaysYmd(targetWeek, -7)

  const targetSheet = ensureTimesheet(user, targetWeek)
  if (isTimesheetLocked(targetSheet.status)) {
    throw new Error('本周工时已锁定，无法复制上周排期')
  }

  const prevSheet = db
    .prepare('SELECT * FROM timesheets WHERE userid = ? AND week_start = ?')
    .get(user.userid, prevWeek) as DbTimesheetRow | undefined

  if (!prevSheet) {
    return { copiedCount: 0 }
  }

  const prevRows = db
    .prepare(`
      SELECT DISTINCT project_id, project_name, task_id, task_name, MAX(billable) AS billable
      FROM time_entries
      WHERE timesheet_id = ?
      GROUP BY project_id, project_name, task_id, task_name
    `)
    .all(prevSheet.id) as Array<{
    project_id: number
    project_name: string
    task_id: number
    task_name: string
    billable: number
  }>

  if (prevRows.length === 0) {
    return { copiedCount: 0 }
  }

  const existingEntries = listEntriesForTimesheet(targetSheet.id)
  const existingKeys = new Set(
    existingEntries.map((e) =>
      makeRowKey(e.projectId, e.projectName, e.taskId, e.taskName),
    ),
  )

  let copiedCount = 0
  const nowIso = new Date().toISOString()
  const insertStmt = db.prepare(`
    INSERT INTO time_entries (
      id, timesheet_id, userid, project_id, project_name,
      task_id, task_name, work_date, hours, billable, note,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '', ?, ?)
  `)

  const tx = db.transaction(() => {
    for (const r of prevRows) {
      const key = makeRowKey(
        Number(r.project_id),
        r.project_name,
        Number(r.task_id),
        r.task_name,
      )
      if (existingKeys.has(key)) continue
      insertStmt.run(
        `te_${crypto.randomBytes(6).toString('hex')}`,
        targetSheet.id,
        user.userid,
        Number(r.project_id),
        r.project_name,
        Number(r.task_id),
        r.task_name,
        targetWeek,
        Number(r.billable) ? 1 : 0,
        nowIso,
        nowIso,
      )
      copiedCount += 1
    }
    if (copiedCount > 0) {
      db.prepare('UPDATE timesheets SET updated_at = ? WHERE id = ?').run(
        nowIso,
        targetSheet.id,
      )
    }
  })
  tx()

  return { copiedCount }
}

// ==================== 计时器 ====================

export function getRunningTimer(userid: number): RunningTimer | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM running_timers WHERE userid = ?')
    .get(userid) as DbTimerRow | undefined
  return row ? mapTimer(row) : null
}

export function startRunningTimer(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  input: {
    projectId: number
    projectName: string
    taskId: number
    taskName: string
    note?: string
    billable?: boolean
  },
): RunningTimer {
  const db = getDb()
  const existing = getRunningTimer(user.userid)
  if (existing) {
    throw new Error('已有正在运行的计时器，请先停止或取消当前计时')
  }

  const today = todayYmd()
  const thisWeek = ensureTimesheet(user, today)
  if (isTimesheetLocked(thisWeek.status)) {
    throw new Error('本周工时已提交或已通过，无法启动新计时')
  }

  const nowIso = new Date().toISOString()
  const projectName = input.projectName.trim() || '未归类项目'
  const taskName = input.taskName.trim() || '即时计时工作'
  const note = (input.note ?? '').trim()
  const billable = input.billable !== undefined ? (input.billable ? 1 : 0) : 1

  db.prepare(`
    INSERT INTO running_timers (
      userid, project_id, project_name, task_id, task_name,
      note, billable, started_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    user.userid,
    input.projectId,
    projectName,
    input.taskId,
    taskName,
    note,
    billable,
    nowIso,
    nowIso,
  )

  return getRunningTimer(user.userid)!
}

export function stopRunningTimer(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  override?: { note?: string; billable?: boolean; now?: Date },
): { timer: RunningTimer; addedHours: number; entry: TimeEntry } {
  const db = getDb()
  const timer = getRunningTimer(user.userid)
  if (!timer) {
    throw new Error('当前没有运行中的计时器')
  }

  const now = override?.now ?? new Date()
  const startedMs = Date.parse(timer.startedAt)
  const elapsedSeconds = Number.isFinite(startedMs)
    ? Math.max(0, Math.floor((now.getTime() - startedMs) / 1000))
    : 0
  const addedHours = secondsToBillableHours(elapsedSeconds)
  const workDate = todayYmd(now)
  const weekStart = getWeekStart(workDate)

  const sheet = ensureTimesheet(user, weekStart)
  if (isTimesheetLocked(sheet.status)) {
    throw new Error('本周工时已提交或已通过，请先撤回或联系管理员解锁后再结算计时')
  }

  const finalNote = (override?.note ?? timer.note ?? '').trim()
  const finalBillable =
    override?.billable !== undefined ? override.billable : timer.billable

  const existing = db
    .prepare(`
      SELECT * FROM time_entries
      WHERE timesheet_id = ?
        AND project_id = ?
        AND project_name = ?
        AND task_id = ?
        AND task_name = ?
        AND work_date = ?
      LIMIT 1
    `)
    .get(
      sheet.id,
      timer.projectId,
      timer.projectName,
      timer.taskId,
      timer.taskName,
      workDate,
    ) as DbEntryRow | undefined

  const mergedHours = roundHours((existing ? Number(existing.hours) : 0) + addedHours)
  const mergedNote =
    existing?.note && finalNote && existing.note !== finalNote
      ? `${existing.note}；${finalNote}`
      : finalNote || existing?.note || ''

  let entry!: TimeEntry
  const tx = db.transaction(() => {
    const saved = upsertTimeEntry(user, {
      weekStart,
      projectId: timer.projectId,
      projectName: timer.projectName,
      taskId: timer.taskId,
      taskName: timer.taskName,
      workDate,
      hours: mergedHours,
      billable: finalBillable,
      note: mergedNote,
      keepZeroRow: true,
    })
    if (!saved) {
      throw new Error('结算计时器写入工时失败')
    }
    entry = saved
    db.prepare('DELETE FROM running_timers WHERE userid = ?').run(user.userid)
  })
  tx()

  return { timer, addedHours, entry }
}

export function cancelRunningTimer(userid: number): boolean {
  const db = getDb()
  const res = db
    .prepare('DELETE FROM running_timers WHERE userid = ?')
    .run(userid)
  return res.changes > 0
}

// ==================== 周报状态机与审批 ====================

export function submitTimesheet(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  weekInput: string,
): { timesheet: TimesheetRecord; totalHours: number } {
  const db = getDb()
  const weekStart = getWeekStart(weekInput)
  const sheet = ensureTimesheet(user, weekStart)

  if (sheet.status === 'submitted') {
    throw new Error('本周周报已提交，正在等待审批')
  }
  if (sheet.status === 'approved') {
    throw new Error('本周周报已审批通过，无需重复提交')
  }

  const entries = listEntriesForTimesheet(sheet.id)
  const totalHours =
    Math.round(entries.reduce((sum, e) => sum + e.hours, 0) * 100) / 100
  if (totalHours <= 0) {
    throw new Error('本周尚未填写有效工时（总工时需大于 0 小时）')
  }

  const nowIso = new Date().toISOString()
  db.prepare(`
    UPDATE timesheets
    SET status = 'submitted',
        submitted_at = ?,
        reject_reason = '',
        updated_at = ?
    WHERE id = ?
  `).run(nowIso, nowIso, sheet.id)

  return {
    timesheet: getTimesheetById(sheet.id)!,
    totalHours,
  }
}

export function withdrawTimesheet(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  weekInput: string,
): TimesheetRecord {
  const db = getDb()
  const weekStart = getWeekStart(weekInput)
  const sheet = ensureTimesheet(user, weekStart)

  if (sheet.status !== 'submitted') {
    throw new Error('仅「待审批」状态的周报支持撤回')
  }

  const nowIso = new Date().toISOString()
  db.prepare(`
    UPDATE timesheets
    SET status = 'draft',
        updated_at = ?
    WHERE id = ?
  `).run(nowIso, sheet.id)

  return getTimesheetById(sheet.id)!
}

export function countPendingApprovals(): number {
  const db = getDb()
  const row = db
    .prepare("SELECT COUNT(*) AS cnt FROM timesheets WHERE status = 'submitted'")
    .get() as { cnt: number }
  return Number(row.cnt) || 0
}

export function listApprovals(filters?: {
  status?: string
  weekStart?: string
}): Array<ApprovalItem> {
  const db = getDb()
  const clauses: Array<string> = []
  const params: Array<unknown> = []

  const st = filters?.status?.trim()
  if (st && ['submitted', 'approved', 'rejected'].includes(st)) {
    clauses.push('status = ?')
    params.push(st)
  } else {
    clauses.push("status IN ('submitted', 'approved', 'rejected')")
  }

  if (filters?.weekStart && filters.weekStart.trim()) {
    clauses.push('week_start = ?')
    params.push(getWeekStart(filters.weekStart))
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const sheets = db
    .prepare(
      `SELECT * FROM timesheets ${whereSql} ORDER BY CASE status WHEN 'submitted' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, week_start DESC, updated_at DESC`,
    )
    .all(...params) as Array<DbTimesheetRow>

  const weeklyCapacity = getWeeklyCapacity()

  return sheets.map((row) => {
    const ts = mapTimesheet(row)
    const entries = listEntriesForTimesheet(ts.id)
    const weekDays = getWeekDays(ts.weekStart)
    const dailyTotals: Record<string, number> = {}
    for (const d of weekDays) dailyTotals[d] = 0

    const projMap = new Map<
      string,
      { projectId: number; projectName: string; hours: number; billableHours: number }
    >()
    let totalHours = 0
    let billableHours = 0

    for (const e of entries) {
      totalHours = Math.round((totalHours + e.hours) * 100) / 100
      if (e.billable) {
        billableHours = Math.round((billableHours + e.hours) * 100) / 100
      }
      if (e.workDate in dailyTotals) {
        dailyTotals[e.workDate] =
          Math.round((dailyTotals[e.workDate] + e.hours) * 100) / 100
      }
      const pk = `${e.projectId}::${e.projectName}`
      const cur = projMap.get(pk) ?? {
        projectId: e.projectId,
        projectName: e.projectName,
        hours: 0,
        billableHours: 0,
      }
      cur.hours = Math.round((cur.hours + e.hours) * 100) / 100
      if (e.billable) {
        cur.billableHours = Math.round((cur.billableHours + e.hours) * 100) / 100
      }
      projMap.set(pk, cur)
    }

    return {
      timesheet: ts,
      totalHours,
      billableHours,
      weeklyCapacity,
      dailyTotals,
      projectBreakdown: Array.from(projMap.values()).sort(
        (a, b) => b.hours - a.hours,
      ),
      entries,
    }
  })
}

export function reviewTimesheet(
  timesheetId: string,
  reviewer: Pick<AuthUser, 'userid' | 'nickname'>,
  action: 'approve' | 'reject' | 'unlock',
  reason?: string,
): TimesheetRecord {
  const db = getDb()
  const sheet = getTimesheetById(timesheetId)
  if (!sheet) {
    throw new Error('周报记录不存在')
  }

  const nowIso = new Date().toISOString()

  if (action === 'approve') {
    if (sheet.status !== 'submitted') {
      throw new Error('仅「待审批」状态的周报可执行通过操作')
    }
    db.prepare(`
      UPDATE timesheets
      SET status = 'approved',
          reviewed_by = ?,
          reviewer_name = ?,
          reviewed_at = ?,
          reject_reason = '',
          updated_at = ?
      WHERE id = ?
    `).run(reviewer.userid, reviewer.nickname, nowIso, nowIso, sheet.id)
  } else if (action === 'reject') {
    if (sheet.status !== 'submitted') {
      throw new Error('仅「待审批」状态的周报可执行驳回操作')
    }
    const cleanReason = (reason ?? '').trim()
    if (!cleanReason) {
      throw new Error('驳回周报时必须填写驳回原因')
    }
    db.prepare(`
      UPDATE timesheets
      SET status = 'rejected',
          reviewed_by = ?,
          reviewer_name = ?,
          reviewed_at = ?,
          reject_reason = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      reviewer.userid,
      reviewer.nickname,
      nowIso,
      cleanReason,
      nowIso,
      sheet.id,
    )
  } else {
    // unlock -> draft
    if (sheet.status === 'draft') {
      throw new Error('该周报已是草稿状态，无需解锁')
    }
    db.prepare(`
      UPDATE timesheets
      SET status = 'draft',
          reviewed_by = ?,
          reviewer_name = ?,
          reviewed_at = ?,
          reject_reason = '',
          updated_at = ?
      WHERE id = ?
    `).run(reviewer.userid, reviewer.nickname, nowIso, nowIso, sheet.id)
  }

  return getTimesheetById(sheet.id)!
}

// ==================== 负荷看板与跨项目报表 ====================

export function getWorkloadReport(
  weekInput: string,
  onlyUserId?: number,
): {
  weekStart: string
  weekEnd: string
  capacity: number
  members: Array<MemberWorkload>
  summary: {
    memberCount: number
    totalHours: number
    avgUtilizationPct: number
    overloadedCount: number
    saturatedCount: number
    lowCount: number
  }
} {
  const db = getDb()
  const weekStart = getWeekStart(weekInput)
  const weekEnd = getWeekEnd(weekStart)
  const capacity = getWeeklyCapacity()

  const sheets = (
    onlyUserId
      ? db
          .prepare(
            'SELECT * FROM timesheets WHERE week_start = ? AND userid = ? ORDER BY user_name ASC',
          )
          .all(weekStart, onlyUserId)
      : db
          .prepare(
            'SELECT * FROM timesheets WHERE week_start = ? ORDER BY user_name ASC',
          )
          .all(weekStart)
  ) as Array<DbTimesheetRow>

  const members: Array<MemberWorkload> = sheets.map((row) => {
    const ts = mapTimesheet(row)
    const entries = listEntriesForTimesheet(ts.id)
    let totalHours = 0
    let billableHours = 0
    const projMap = new Map<
      string,
      { projectId: number; projectName: string; hours: number }
    >()

    for (const e of entries) {
      totalHours = Math.round((totalHours + e.hours) * 100) / 100
      if (e.billable) {
        billableHours = Math.round((billableHours + e.hours) * 100) / 100
      }
      const pk = `${e.projectId}::${e.projectName}`
      const cur = projMap.get(pk) ?? {
        projectId: e.projectId,
        projectName: e.projectName,
        hours: 0,
      }
      cur.hours = Math.round((cur.hours + e.hours) * 100) / 100
      projMap.set(pk, cur)
    }

    const utilizationPct =
      capacity > 0 ? Math.round((totalHours / capacity) * 1000) / 10 : 0

    return {
      userid: ts.userid,
      userName: ts.userName || `用户#${ts.userid}`,
      userAvatar: ts.userAvatar || '',
      weekStart,
      status: ts.status,
      totalHours,
      billableHours,
      capacity,
      utilizationPct,
      workloadStatus: classifyWorkload(utilizationPct),
      projects: Array.from(projMap.values()).sort((a, b) => b.hours - a.hours),
    }
  })

  members.sort((a, b) => b.utilizationPct - a.utilizationPct)

  const totalHours =
    Math.round(members.reduce((sum, m) => sum + m.totalHours, 0) * 100) / 100
  const avgUtilizationPct =
    members.length > 0
      ? Math.round(
          (members.reduce((sum, m) => sum + m.utilizationPct, 0) /
            members.length) *
            10,
        ) / 10
      : 0

  return {
    weekStart,
    weekEnd,
    capacity,
    members,
    summary: {
      memberCount: members.length,
      totalHours,
      avgUtilizationPct,
      overloadedCount: members.filter((m) => m.workloadStatus === 'overloaded')
        .length,
      saturatedCount: members.filter((m) => m.workloadStatus === 'saturated')
        .length,
      lowCount: members.filter((m) => m.workloadStatus === 'low').length,
    },
  }
}

export function getProjectReport(
  startDate: string,
  endDate: string,
  onlyUserId?: number,
): {
  startDate: string
  endDate: string
  totalHours: number
  totalManDays: number
  billableHours: number
  billablePct: number
  projects: Array<ProjectReportItem>
} {
  const db = getDb()
  const rows = (
    onlyUserId
      ? db
          .prepare(`
            SELECT e.*, t.user_name, t.user_avatar
            FROM time_entries e
            JOIN timesheets t ON t.id = e.timesheet_id
            WHERE e.work_date >= ? AND e.work_date <= ? AND e.userid = ? AND e.hours > 0
            ORDER BY e.project_name ASC
          `)
          .all(startDate, endDate, onlyUserId)
      : db
          .prepare(`
            SELECT e.*, t.user_name, t.user_avatar
            FROM time_entries e
            JOIN timesheets t ON t.id = e.timesheet_id
            WHERE e.work_date >= ? AND e.work_date <= ? AND e.hours > 0
            ORDER BY e.project_name ASC
          `)
          .all(startDate, endDate)
  ) as Array<DbEntryRow & { user_name: string; user_avatar: string }>

  const projMap = new Map<
    string,
    {
      projectId: number
      projectName: string
      totalHours: number
      billableHours: number
      members: Map<
        number,
        {
          userid: number
          userName: string
          userAvatar: string
          hours: number
          billableHours: number
        }
      >
    }
  >()

  let grandTotal = 0
  let grandBillable = 0

  for (const r of rows) {
    const h = roundHours(Number(r.hours))
    const isBill = Boolean(r.billable)
    grandTotal = Math.round((grandTotal + h) * 100) / 100
    if (isBill) grandBillable = Math.round((grandBillable + h) * 100) / 100

    const pk = `${r.project_id}::${r.project_name}`
    let proj = projMap.get(pk)
    if (!proj) {
      proj = {
        projectId: Number(r.project_id),
        projectName: r.project_name || '未归类项目',
        totalHours: 0,
        billableHours: 0,
        members: new Map(),
      }
      projMap.set(pk, proj)
    }
    proj.totalHours = Math.round((proj.totalHours + h) * 100) / 100
    if (isBill) {
      proj.billableHours = Math.round((proj.billableHours + h) * 100) / 100
    }

    const uid = Number(r.userid)
    const m = proj.members.get(uid) ?? {
      userid: uid,
      userName: r.user_name || `用户#${uid}`,
      userAvatar: r.user_avatar || '',
      hours: 0,
      billableHours: 0,
    }
    m.hours = Math.round((m.hours + h) * 100) / 100
    if (isBill) {
      m.billableHours = Math.round((m.billableHours + h) * 100) / 100
    }
    proj.members.set(uid, m)
  }

  const projects: Array<ProjectReportItem> = Array.from(projMap.values())
    .map((p) => {
      const nonBillable =
        Math.round((p.totalHours - p.billableHours) * 100) / 100
      return {
        projectId: p.projectId,
        projectName: p.projectName,
        totalHours: p.totalHours,
        manDays: Math.round((p.totalHours / 8) * 100) / 100,
        billableHours: p.billableHours,
        nonBillableHours: nonBillable,
        billablePct:
          p.totalHours > 0
            ? Math.round((p.billableHours / p.totalHours) * 1000) / 10
            : 0,
        memberCount: p.members.size,
        members: Array.from(p.members.values()).sort(
          (a, b) => b.hours - a.hours,
        ),
      }
    })
    .sort((a, b) => b.totalHours - a.totalHours)

  return {
    startDate,
    endDate,
    totalHours: grandTotal,
    totalManDays: Math.round((grandTotal / 8) * 100) / 100,
    billableHours: grandBillable,
    billablePct:
      grandTotal > 0 ? Math.round((grandBillable / grandTotal) * 1000) / 10 : 0,
    projects,
  }
}

/** 找出当周未提交或工时低于阈值的已知成员（用于定时漏填提醒） */
export function findMembersNeedingReminder(
  weekStartInput: string,
  minHours: number,
): Array<{
  userid: number
  userName: string
  status: TimesheetStatus | 'missing'
  loggedHours: number
}> {
  const db = getDb()
  const weekStart = getWeekStart(weekStartInput)

  const knownUsers = db
    .prepare(
      'SELECT userid, MAX(user_name) AS user_name FROM timesheets GROUP BY userid',
    )
    .all() as Array<{ userid: number; user_name: string }>

  const result: Array<{
    userid: number
    userName: string
    status: TimesheetStatus | 'missing'
    loggedHours: number
  }> = []

  for (const u of knownUsers) {
    const uid = Number(u.userid)
    const sheet = db
      .prepare('SELECT * FROM timesheets WHERE userid = ? AND week_start = ?')
      .get(uid, weekStart) as DbTimesheetRow | undefined

    if (!sheet) {
      result.push({
        userid: uid,
        userName: u.user_name || `用户#${uid}`,
        status: 'missing',
        loggedHours: 0,
      })
      continue
    }

    const totalRow = db
      .prepare(
        'SELECT COALESCE(SUM(hours), 0) AS total FROM time_entries WHERE timesheet_id = ?',
      )
      .get(sheet.id) as { total: number }
    const loggedHours = Math.round(Number(totalRow.total || 0) * 100) / 100

    const status = sheet.status as TimesheetStatus
    if (status === 'draft' || status === 'rejected' || loggedHours < minHours) {
      result.push({
        userid: uid,
        userName: sheet.user_name || u.user_name || `用户#${uid}`,
        status,
        loggedHours,
      })
    }
  }

  return result
}
