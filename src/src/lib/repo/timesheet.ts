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
import {
  classifyBudgetStatus,
  getProjectAllTimeHoursMap,
  listProjectBudgets,
} from '#/lib/repo/budgets'
import { getEffectiveWeeklyCapacity } from '#/lib/repo/calendar'
import type {
  ApprovalItem,
  AuthUser,
  MemberWorkload,
  ProjectReportItem,
  RunningTimer,
  SuggestedTask,
  SuggestedTaskReason,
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
  approver_user_id?: number | null
  department_name?: string | null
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
    approverUserId:
      r.approver_user_id !== null && r.approver_user_id !== undefined
        ? Number(r.approver_user_id)
        : null,
    departmentName: r.department_name || '',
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
  const cal = getEffectiveWeeklyCapacity(weekStart)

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
    weeklyCapacity: cal.effectiveWeeklyCapacity,
    baseWeeklyCapacity: cal.baseWeeklyCapacity,
    holidayCount: cal.holidayCount,
    makeupWorkdayCount: cal.makeupWorkdayCount,
    calendarOverrides: cal.overrides,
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
  approverMeta?: { approverUserId?: number | null; departmentName?: string },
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

  const approverUserId =
    approverMeta?.approverUserId && approverMeta.approverUserId > 0
      ? approverMeta.approverUserId
      : null
  const departmentName = (approverMeta?.departmentName ?? '').trim()

  const nowIso = new Date().toISOString()
  db.prepare(`
    UPDATE timesheets
    SET status = 'submitted',
        submitted_at = ?,
        reject_reason = '',
        approver_user_id = ?,
        department_name = ?,
        updated_at = ?
    WHERE id = ?
  `).run(nowIso, approverUserId, departmentName, nowIso, sheet.id)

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

export function countPendingApprovals(approverUserId?: number): number {
  const db = getDb()
  const row = (
    approverUserId && approverUserId > 0
      ? db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM timesheets WHERE status = 'submitted' AND approver_user_id = ?",
          )
          .get(approverUserId)
      : db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM timesheets WHERE status = 'submitted'",
          )
          .get()
  ) as { cnt: number }
  return Number(row.cnt) || 0
}

export function hasAssignedApprovals(userid: number): boolean {
  if (!Number.isInteger(userid) || userid <= 0) return false
  const db = getDb()
  const row = db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM timesheets WHERE approver_user_id = ?',
    )
    .get(userid) as { cnt: number }
  return (Number(row.cnt) || 0) > 0
}

export function listDistinctApproverIds(): Array<number> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT DISTINCT approver_user_id FROM timesheets WHERE approver_user_id IS NOT NULL AND approver_user_id > 0',
    )
    .all() as Array<{ approver_user_id: number }>
  return rows
    .map((r) => Number(r.approver_user_id))
    .filter((id) => Number.isInteger(id) && id > 0)
}

export function listApprovals(filters?: {
  status?: string
  weekStart?: string
  approverUserId?: number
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

  if (filters?.approverUserId && filters.approverUserId > 0) {
    clauses.push('approver_user_id = ?')
    params.push(filters.approverUserId)
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const sheets = db
    .prepare(
      `SELECT * FROM timesheets ${whereSql} ORDER BY CASE status WHEN 'submitted' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, week_start DESC, updated_at DESC`,
    )
    .all(...params) as Array<DbTimesheetRow>

  return sheets.map((row) => {
    const ts = mapTimesheet(row)
    const weeklyCapacity = getEffectiveWeeklyCapacity(ts.weekStart)
      .effectiveWeeklyCapacity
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
  baseCapacity: number
  holidayCount: number
  makeupWorkdayCount: number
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
  const cal = getEffectiveWeeklyCapacity(weekStart)
  const capacity = cal.effectiveWeeklyCapacity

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

    // 若整周全休（capacity === 0），不误报超载或偏低
    const utilizationPct =
      capacity > 0 ? Math.round((totalHours / capacity) * 1000) / 10 : 0
    const workloadStatus: WorkloadStatus =
      capacity <= 0 ? 'normal' : classifyWorkload(utilizationPct)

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
      workloadStatus,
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
    baseCapacity: cal.baseWeeklyCapacity,
    holidayCount: cal.holidayCount,
    makeupWorkdayCount: cal.makeupWorkdayCount,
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
  budgetSummary: {
    budgetedProjectCount: number
    alertProjectCount: number
    totalEstimatedCost: number
    totalEstimatedRevenue: number
    hasRates: boolean
  }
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

  const budgets = listProjectBudgets()
  const budgetById = new Map(budgets.map((b) => [b.projectId, b]))
  const allTimeMap = getProjectAllTimeHoursMap()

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

  let totalEstimatedCost = 0
  let totalEstimatedRevenue = 0
  let hasRates = false

  const projects: Array<ProjectReportItem> = Array.from(projMap.values())
    .map((p) => {
      const nonBillable =
        Math.round((p.totalHours - p.billableHours) * 100) / 100
      const budget = budgetById.get(String(p.projectId)) ?? null
      const allTimeHours = allTimeMap.get(String(p.projectId)) ?? p.totalHours
      const budgetHours = budget ? budget.budgetHours : null
      const budgetPersonDays = budget ? budget.budgetPersonDays : null
      const burnPct =
        budgetHours && budgetHours > 0
          ? Math.round((allTimeHours / budgetHours) * 1000) / 10
          : null
      const remainingHours =
        budgetHours !== null
          ? Math.round((budgetHours - allTimeHours) * 100) / 100
          : null
      const budgetStatus = classifyBudgetStatus(
        burnPct,
        budget ? budget.alertThresholdPct : null,
      )
      const costRate = budget?.costRate ?? 0
      const billableRate = budget?.billableRate ?? 0
      const estimatedCost = Math.round(p.totalHours * costRate * 100) / 100
      const estimatedRevenue =
        Math.round(p.billableHours * billableRate * 100) / 100

      if (costRate > 0 || billableRate > 0) hasRates = true
      totalEstimatedCost =
        Math.round((totalEstimatedCost + estimatedCost) * 100) / 100
      totalEstimatedRevenue =
        Math.round((totalEstimatedRevenue + estimatedRevenue) * 100) / 100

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
        budgetHours,
        budgetPersonDays,
        allTimeHours,
        burnPct,
        remainingHours,
        budgetStatus,
        costRate,
        billableRate,
        estimatedCost,
        estimatedRevenue,
        alertThresholdPct: budget ? budget.alertThresholdPct : null,
        ownerUserId: budget ? budget.ownerUserId : null,
        members: Array.from(p.members.values()).sort(
          (a, b) => b.hours - a.hours,
        ),
      }
    })
    .sort((a, b) => b.totalHours - a.totalHours)

  const budgetedProjectCount = budgets.length
  const alertProjectCount = budgets.filter(
    (b) => b.budgetStatus === 'warning' || b.budgetStatus === 'exceeded',
  ).length

  return {
    startDate,
    endDate,
    totalHours: grandTotal,
    totalManDays: Math.round((grandTotal / 8) * 100) / 100,
    billableHours: grandBillable,
    billablePct:
      grandTotal > 0 ? Math.round((grandBillable / grandTotal) * 1000) / 10 : 0,
    budgetSummary: {
      budgetedProjectCount,
      alertProjectCount,
      totalEstimatedCost,
      totalEstimatedRevenue,
      hasRates,
    },
    projects,
  }
}

export interface RawDooTaskTask {
  id: number
  name: string
  projectId: number
  projectName: string
  completeAt: string | null
  updatedAt: string | null
  startAt: string | null
  endAt: string | null
  userIds: Array<number>
}

function extractYmdPrefix(raw: string | null | undefined): string | null {
  if (!raw) return null
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim())
  return m ? m[1] : null
}

/**
 * 智能任务推荐排序与去重标注：
 * 1) 优先展示当前用户参与/负责且本周有更新或进行中的未完成任务
 * 2) 其次展示近期活跃任务
 * 3) 标注 alreadyInWeek（是否已在目标周工时表中）及推荐原因标签
 */
export function buildSuggestedTasks(params: {
  rawTasks: Array<RawDooTaskTask>
  currentUserId: number
  weekStart: string
  existingRows: Array<TimesheetRow>
}): Array<SuggestedTask> {
  const weekStart = getWeekStart(params.weekStart)
  const weekEnd = getWeekEnd(weekStart)

  const existingTaskIds = new Set<number>()
  const existingKeys = new Set<string>()
  for (const r of params.existingRows) {
    if (r.taskId > 0) existingTaskIds.add(r.taskId)
    existingKeys.add(makeRowKey(r.projectId, r.projectName, r.taskId, r.taskName))
  }

  const scored = params.rawTasks
    .filter((t) => t.id > 0 && t.name.trim().length > 0)
    .map((t) => {
      const assignedToMe = t.userIds.includes(params.currentUserId)
      const isIncomplete = !t.completeAt
      const updatedYmd = extractYmdPrefix(t.updatedAt)
      const endYmd = extractYmdPrefix(t.endAt)
      const updatedThisWeek = Boolean(
        updatedYmd && updatedYmd >= weekStart && updatedYmd <= weekEnd,
      )
      const dueThisWeek = Boolean(
        endYmd && endYmd >= weekStart && endYmd <= weekEnd,
      )

      const reasonTags: Array<SuggestedTaskReason> = []
      if (updatedThisWeek) reasonTags.push('updated_this_week')
      if (dueThisWeek) reasonTags.push('due_this_week')
      if (isIncomplete) reasonTags.push('in_progress')
      if (assignedToMe) reasonTags.push('assigned_to_me')

      const alreadyInWeek =
        existingTaskIds.has(t.id) ||
        existingKeys.has(
          makeRowKey(t.projectId, t.projectName, t.id, t.name),
        )

      // 相关性权重：本人参与+未完成+本周更新 > 本人参与+进行中 > 本周更新 > 其他；已导入排在后面便于勾选
      let score = 0
      if (!alreadyInWeek) score += 100
      if (assignedToMe) score += 40
      if (isIncomplete) score += 25
      if (updatedThisWeek) score += 20
      if (dueThisWeek) score += 15

      const item: SuggestedTask = {
        taskId: t.id,
        taskTitle: t.name.trim(),
        projectId: t.projectId,
        projectName: t.projectName.trim() || `项目#${t.projectId}`,
        completeAt: t.completeAt,
        updatedAt: t.updatedAt,
        startAt: t.startAt,
        endAt: t.endAt,
        assignedToMe,
        alreadyInWeek,
        reasonTags,
      }
      return { item, score, updatedAt: t.updatedAt || '' }
    })

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.updatedAt !== a.updatedAt) return b.updatedAt.localeCompare(a.updatedAt)
    return b.item.taskId - a.item.taskId
  })

  return scored.map((s) => s.item)
}

/** 批量从 DooTask 任务一键导入目标周工时行（幂等去重，支持预填默认工时） */
export function importTasksToWeek(
  user: Pick<AuthUser, 'userid' | 'nickname' | 'avatar'>,
  input: {
    weekStart: string
    items: Array<{
      projectId: number
      projectName: string
      taskId: number
      taskTitle: string
      billable?: boolean
      defaultDay?: string
      defaultHours?: number
    }>
  },
): { importedCount: number; skippedCount: number; touchedProjectIds: Array<number> } {
  const weekStart = getWeekStart(input.weekStart)
  const weekDays = getWeekDays(weekStart)
  const sheet = ensureTimesheet(user, weekStart)
  if (isTimesheetLocked(sheet.status)) {
    throw new Error('本周工时已提交或已通过，当前锁定不可导入任务')
  }

  const today = todayYmd()
  const fallbackDay = weekDays.includes(today) ? today : weekStart
  const existingEntries = listEntriesForTimesheet(sheet.id)
  const existingRowKeys = new Set(
    existingEntries.map((e) =>
      makeRowKey(e.projectId, e.projectName, e.taskId, e.taskName),
    ),
  )

  let importedCount = 0
  let skippedCount = 0
  const touchedProjectIds = new Set<number>()

  for (const raw of input.items) {
    const projectId = Number(raw.projectId) || 0
    const projectName = (raw.projectName || '').trim() || '未归类项目'
    const taskId = Number(raw.taskId) || 0
    const taskName = (raw.taskTitle || '').trim()
    if (!taskName) continue

    const rowKey = makeRowKey(projectId, projectName, taskId, taskName)
    const defaultHours = roundHours(Number(raw.defaultHours ?? 0) || 0)
    const targetDay =
      raw.defaultDay && weekDays.includes(raw.defaultDay)
        ? raw.defaultDay
        : fallbackDay

    if (existingRowKeys.has(rowKey) && defaultHours <= 0) {
      skippedCount += 1
      continue
    }

    upsertTimeEntry(user, {
      weekStart,
      projectId,
      projectName,
      taskId,
      taskName,
      workDate: targetDay,
      hours: defaultHours,
      billable: raw.billable !== undefined ? raw.billable : true,
      note: '',
      keepZeroRow: true,
    })

    existingRowKeys.add(rowKey)
    importedCount += 1
    if (projectId > 0 && defaultHours > 0) {
      touchedProjectIds.add(projectId)
    }
  }

  return {
    importedCount,
    skippedCount,
    touchedProjectIds: Array.from(touchedProjectIds),
  }
}

export interface ExportDetailRow {
  workDate: string
  userid: number
  userName: string
  departmentName: string
  projectId: number
  projectName: string
  taskId: number
  taskName: string
  hours: number
  billable: boolean
  costRate: number
  billableRate: number
  estimatedCost: number
  estimatedRevenue: number
  note: string
  status: TimesheetStatus
}

/** 导出专用：查询指定日期区间的全部工时明细（关联成员、部门、预算费率与周报状态） */
export function listExportDetailRows(
  startDate: string,
  endDate: string,
  onlyUserId?: number,
): Array<ExportDetailRow> {
  const db = getDb()
  const rows = (
    onlyUserId
      ? db
          .prepare(`
            SELECT e.*, t.user_name, t.department_name, t.status AS ts_status
            FROM time_entries e
            JOIN timesheets t ON t.id = e.timesheet_id
            WHERE e.work_date >= ? AND e.work_date <= ? AND e.userid = ? AND e.hours > 0
            ORDER BY e.work_date ASC, t.user_name ASC, e.project_name ASC
          `)
          .all(startDate, endDate, onlyUserId)
      : db
          .prepare(`
            SELECT e.*, t.user_name, t.department_name, t.status AS ts_status
            FROM time_entries e
            JOIN timesheets t ON t.id = e.timesheet_id
            WHERE e.work_date >= ? AND e.work_date <= ? AND e.hours > 0
            ORDER BY e.work_date ASC, t.user_name ASC, e.project_name ASC
          `)
          .all(startDate, endDate)
  ) as Array<
    DbEntryRow & {
      user_name: string
      department_name?: string | null
      ts_status: string
    }
  >

  const budgets = listProjectBudgets()
  const budgetById = new Map(budgets.map((b) => [b.projectId, b]))

  return rows.map((r) => {
    const hours = roundHours(Number(r.hours))
    const billable = Boolean(r.billable)
    const budget = budgetById.get(String(r.project_id))
    const costRate = budget?.costRate ?? 0
    const billableRate = budget?.billableRate ?? 0
    return {
      workDate: r.work_date,
      userid: Number(r.userid),
      userName: r.user_name || `用户#${r.userid}`,
      departmentName: r.department_name || '',
      projectId: Number(r.project_id),
      projectName: r.project_name || '未归类项目',
      taskId: Number(r.task_id),
      taskName: r.task_name || '',
      hours,
      billable,
      costRate,
      billableRate,
      estimatedCost: Math.round(hours * costRate * 100) / 100,
      estimatedRevenue: billable
        ? Math.round(hours * billableRate * 100) / 100
        : 0,
      note: r.note || '',
      status: (r.ts_status || 'draft') as TimesheetStatus,
    }
  })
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
