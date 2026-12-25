import { beforeEach, describe, expect, it } from 'vitest'
import {
  addDaysYmd,
  getWeekDays,
  getWeekStart,
  secondsToBillableHours,
} from '#/lib/dates'
import { resetDbForTesting } from '#/lib/db'
import { resolveDepartmentApprover } from '#/lib/departments'
import {
  checkAndNotifyProjectBudget,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
} from '#/lib/dootask-server'
import {
  handleBatchApprovals,
  handleCopyPreviousWeek,
  handleDeleteBudget,
  handleImportTasks,
  handleListApprovals,
  handlePresetCalendar,
  handleReviewApproval,
  handleShortDownload,
  handleSignDownload,
  handleSubmitTimesheet,
  handleUpsertBudget,
  handleUpsertCalendar,
  handleUpsertEntry,
  handleWithdrawTimesheet,
} from '#/lib/handlers/timesheet'
import { runReminderCheck, scaleMinHoursForWeek } from '#/lib/reminder-job'
import {
  classifyBudgetStatus,
  getProjectBudget,
  upsertProjectBudget,
} from '#/lib/repo/budgets'
import {
  calculateEffectiveWeeklyCapacity,
  upsertCalendarOverride,
} from '#/lib/repo/calendar'
import { saveReminderConfig } from '#/lib/repo/settings'
import {
  buildSuggestedTasks,
  buildWeeklyTimesheetResponse,
  cancelRunningTimer,
  classifyWorkload,
  copyPreviousWeekRows,
  countPendingApprovals,
  deleteTimesheetRow,
  getProjectReport,
  getRunningTimer,
  getWorkloadReport,
  startRunningTimer,
  stopRunningTimer,
  submitTimesheet,
  upsertTimeEntry,
} from '#/lib/repo/timesheet'

const ADMIN_USER = {
  userid: 1,
  nickname: '管理员',
  email: 'admin@test.local',
  avatar: '',
  identity: ['admin'],
}

const MEMBER_USER = {
  userid: 201,
  nickname: '张工',
  email: 'zhang@test.local',
  avatar: '',
  identity: [],
}

function authRequest(
  url: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Request {
  const headers = new Headers()
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`)
  }
  let body: string | undefined
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(options.body)
  }
  return new Request(url, {
    method: options.method ?? 'GET',
    headers,
    body,
  })
}

describe('timesheet core logic', () => {
  beforeEach(() => {
    resetDbForTesting()
    setTokenVerifierForTesting(async (token) => {
      if (token === 'tok-admin') return ADMIN_USER
      if (token === 'tok-member') return MEMBER_USER
      return null
    })
    setNotifySenderForTesting(async () => true)
  })

  it('computes natural Monday-Sunday weeks and timer rounding accurately', () => {
    // 2026-12-22 is Tuesday -> Monday is 2026-12-21
    expect(getWeekStart('2026-12-22')).toBe('2026-12-21')
    // Sunday 2026-12-27 -> Monday is 2026-12-21
    expect(getWeekStart('2026-12-27')).toBe('2026-12-21')
    expect(getWeekDays('2026-12-22')).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ])

    expect(secondsToBillableHours(120)).toBe(0.25) // min 0.25h
    expect(secondsToBillableHours(3600)).toBe(1)
    expect(secondsToBillableHours(5400)).toBe(1.5)
  })

  it('persists running timer, logs settled hours on stop, and supports cancel', () => {
    const started = startRunningTimer(MEMBER_USER, {
      projectId: 1001,
      projectName: '插件平台',
      taskId: 5001,
      taskName: '接口开发',
      note: '联调测试',
      billable: true,
    })
    expect(started.userid).toBe(MEMBER_USER.userid)
    expect(getRunningTimer(MEMBER_USER.userid)?.taskName).toBe('接口开发')

    // Simulate 1.5h later
    const later = new Date(Date.parse(started.startedAt) + 5400 * 1000)
    const stopped = stopRunningTimer(MEMBER_USER, { now: later })
    expect(stopped.addedHours).toBe(1.5)
    expect(stopped.entry.hours).toBe(1.5)
    expect(getRunningTimer(MEMBER_USER.userid)).toBeNull()

    // Start again and cancel
    startRunningTimer(MEMBER_USER, {
      projectId: 1001,
      projectName: '插件平台',
      taskId: 5002,
      taskName: '临时排查',
    })
    expect(cancelRunningTimer(MEMBER_USER.userid)).toBe(true)
    expect(getRunningTimer(MEMBER_USER.userid)).toBeNull()
  })

  it('manages weekly grid entries, row deletion, and copy-previous-week', () => {
    const lastWeek = '2026-12-14'
    const thisWeek = '2026-12-21'

    upsertTimeEntry(MEMBER_USER, {
      weekStart: lastWeek,
      projectId: 1001,
      projectName: '项目A',
      taskId: 1,
      taskName: '任务1',
      workDate: '2026-12-14',
      hours: 6,
      billable: true,
      note: '周一开发',
    })
    upsertTimeEntry(MEMBER_USER, {
      weekStart: lastWeek,
      projectId: 1002,
      projectName: '项目B',
      taskId: 2,
      taskName: '任务2',
      workDate: '2026-12-15',
      hours: 4.5,
      billable: false,
    })

    const copied = copyPreviousWeekRows(MEMBER_USER, thisWeek)
    expect(copied.copiedCount).toBe(2)

    const sheet = buildWeeklyTimesheetResponse(MEMBER_USER, thisWeek)
    expect(sheet.rows.length).toBe(2)
    expect(sheet.totalHours).toBe(0)

    const deleted = deleteTimesheetRow(MEMBER_USER, {
      weekStart: thisWeek,
      projectId: 1002,
      projectName: '项目B',
      taskId: 2,
      taskName: '任务2',
    })
    expect(deleted).toBe(1)
    expect(buildWeeklyTimesheetResponse(MEMBER_USER, thisWeek).rows.length).toBe(1)
  })

  it('enforces approval workflow state machine and admin RBAC', async () => {
    const weekStart = '2026-12-21'

    // Member logs 8h
    const upsertRes = await handleUpsertEntry(
      authRequest('http://localhost/apps/timesheet/api/timesheet/entries', {
        method: 'PUT',
        token: 'tok-member',
        body: {
          weekStart,
          projectId: 1001,
          projectName: '核心研发',
          taskId: 10,
          taskName: '模块联调',
          workDate: '2026-12-21',
          hours: 8,
          billable: true,
        },
      }),
    )
    expect(upsertRes.status).toBe(200)

    // Submit week -> locked
    const subRes = await handleSubmitTimesheet(
      authRequest('http://localhost/apps/timesheet/api/timesheet/submit', {
        method: 'POST',
        token: 'tok-member',
        body: { weekStart },
      }),
    )
    expect(subRes.status).toBe(200)
    expect(countPendingApprovals()).toBe(1)

    // Editing while submitted is rejected
    const lockedRes = await handleUpsertEntry(
      authRequest('http://localhost/apps/timesheet/api/timesheet/entries', {
        method: 'PUT',
        token: 'tok-member',
        body: {
          weekStart,
          projectId: 1001,
          projectName: '核心研发',
          taskId: 10,
          taskName: '模块联调',
          workDate: '2026-12-22',
          hours: 4,
        },
      }),
    )
    expect(lockedRes.status).toBe(400)

    // Non-admin cannot view approvals
    const forbiddenRes = await handleListApprovals(
      authRequest('http://localhost/apps/timesheet/api/approvals', {
        token: 'tok-member',
      }),
    )
    expect(forbiddenRes.status).toBe(403)

    // Member withdraws -> back to draft, then re-submits
    const withdrawRes = await handleWithdrawTimesheet(
      authRequest('http://localhost/apps/timesheet/api/timesheet/withdraw', {
        method: 'POST',
        token: 'tok-member',
        body: { weekStart },
      }),
    )
    expect(withdrawRes.status).toBe(200)
    expect(countPendingApprovals()).toBe(0)

    submitTimesheet(MEMBER_USER, weekStart)
    const sheetId = `ts_${MEMBER_USER.userid}_${weekStart}`

    // Reject without reason fails
    const badReject = await handleReviewApproval(
      authRequest(`http://localhost/apps/timesheet/api/approvals/${sheetId}/reject`, {
        method: 'POST',
        token: 'tok-admin',
        body: { reason: '   ' },
      }),
      sheetId,
      'reject',
    )
    expect(badReject.status).toBe(400)

    // Reject with reason succeeds
    const okReject = await handleReviewApproval(
      authRequest(`http://localhost/apps/timesheet/api/approvals/${sheetId}/reject`, {
        method: 'POST',
        token: 'tok-admin',
        body: { reason: '请补充周二工时明细' },
      }),
      sheetId,
      'reject',
    )
    expect(okReject.status).toBe(200)
    const rejectedData = (await okReject.json()) as {
      timesheet: { status: string; rejectReason: string }
    }
    expect(rejectedData.timesheet.status).toBe('rejected')
    expect(rejectedData.timesheet.rejectReason).toBe('请补充周二工时明细')

    // Re-submit & batch approve & unlock
    submitTimesheet(MEMBER_USER, weekStart)
    const batchRes = await handleBatchApprovals(
      authRequest('http://localhost/apps/timesheet/api/approvals/batch', {
        method: 'POST',
        token: 'tok-admin',
        body: { ids: [sheetId], action: 'approve' },
      }),
    )
    expect(batchRes.status).toBe(200)
    expect(countPendingApprovals()).toBe(0)

    const unlockRes = await handleReviewApproval(
      authRequest(`http://localhost/apps/timesheet/api/approvals/${sheetId}/unlock`, {
        method: 'POST',
        token: 'tok-admin',
      }),
      sheetId,
      'unlock',
    )
    expect(unlockRes.status).toBe(200)
    const unlockedData = (await unlockRes.json()) as {
      timesheet: { status: string }
    }
    expect(unlockedData.timesheet.status).toBe('draft')
  })

  it('calculates workload utilization and cross-project man-days + CSV one-time download', async () => {
    expect(classifyWorkload(55)).toBe('low')
    expect(classifyWorkload(75)).toBe('normal')
    expect(classifyWorkload(92)).toBe('saturated')
    expect(classifyWorkload(110)).toBe('overloaded')

    const week = '2026-12-21'
    upsertTimeEntry(MEMBER_USER, {
      weekStart: week,
      projectId: 1001,
      projectName: '研发项目',
      taskId: 1,
      taskName: '开发',
      workDate: '2026-12-21',
      hours: 16,
      billable: true,
    })
    upsertTimeEntry(MEMBER_USER, {
      weekStart: week,
      projectId: 1001,
      projectName: '研发项目',
      taskId: 2,
      taskName: '会议',
      workDate: '2026-12-22',
      hours: 8,
      billable: false,
    })

    const workload = getWorkloadReport(week)
    expect(workload.members.length).toBe(1)
    expect(workload.members[0].totalHours).toBe(24)
    expect(workload.members[0].utilizationPct).toBe(60)
    expect(workload.members[0].workloadStatus).toBe('normal')

    const report = getProjectReport('2026-12-21', '2026-12-27')
    expect(report.totalHours).toBe(24)
    expect(report.totalManDays).toBe(3) // 24 / 8 = 3 man-days
    expect(report.billableHours).toBe(16)
    expect(report.projects[0].billablePct).toBe(66.7)

    // Sign CSV download (?format=csv compatibility) & consume once
    const signRes = await handleSignDownload(
      authRequest('http://localhost/apps/timesheet/api/downloads/sign?format=csv', {
        method: 'POST',
        token: 'tok-admin',
        body: { type: 'projects', range: 'custom', start: '2026-12-21', end: '2026-12-27' },
      }),
    )
    expect(signRes.status).toBe(200)
    const signed = (await signRes.json()) as { downloadUrl: string }
    const token = signed.downloadUrl.split('/').pop()!

    const dl1 = await handleShortDownload(
      authRequest(`http://localhost${signed.downloadUrl}`),
      token,
    )
    expect(dl1.status).toBe(200)
    const csvText = await dl1.text()
    expect(csvText).toContain('研发项目')
    expect(csvText).toContain('24')

    // Second access expires (one-time token)
    const dl2 = await handleShortDownload(
      authRequest(`http://localhost${signed.downloadUrl}`),
      token,
    )
    expect(dl2.status).toBe(410)
  })

  it('triggers scheduled missing-timesheet reminder once per week', async () => {
    const sentTo: Array<{ userid: number; text: string }> = []
    setNotifySenderForTesting(async (userid, text) => {
      sentTo.push({ userid, text })
      return true
    })

    // Create a draft timesheet with 8h (< 32h threshold)
    const weekStart = '2026-12-21'
    upsertTimeEntry(MEMBER_USER, {
      weekStart,
      projectId: 1001,
      projectName: '研发项目',
      taskId: 1,
      taskName: '开发',
      workDate: '2026-12-21',
      hours: 8,
    })

    saveReminderConfig({
      enabled: true,
      dayOfWeek: 5, // Friday
      time: '17:00',
      minHours: 32,
      lastSentWeek: null,
    })

    // Friday 2026-12-25 17:00 local time
    const friday1700 = new Date(2026, 11, 25, 17, 0, 0)
    const r1 = await runReminderCheck(friday1700)
    expect(r1.due).toBe(true)
    expect(r1.targeted).toBe(1)
    expect(r1.sent).toBe(1)
    expect(sentTo.length).toBe(1)
    expect(sentTo[0].userid).toBe(MEMBER_USER.userid)
    expect(sentTo[0].text).toContain('**【工时提醒】')
    expect(sentTo[0].text).toContain('data-app-key="home"')

    // Running again in the same week is idempotent
    const r2 = await runReminderCheck(friday1700)
    expect(r2.due).toBe(false)
    expect(r2.skippedReason).toBe('already_sent_this_week')

    // Copy previous week handler test
    const nextWeek = addDaysYmd(weekStart, 7)
    const copyRes = await handleCopyPreviousWeek(
      authRequest('http://localhost/apps/timesheet/api/timesheet/copy-previous', {
        method: 'POST',
        token: 'tok-member',
        body: { weekStart: nextWeek },
      }),
    )
    expect(copyRes.status).toBe(200)
  })

  it('computes project budget burn rate, deduplicated alerts, and resets when budget is raised', async () => {
    expect(classifyBudgetStatus(null, null)).toBe('none')
    expect(classifyBudgetStatus(65, 80)).toBe('normal')
    expect(classifyBudgetStatus(80, 80)).toBe('warning')
    expect(classifyBudgetStatus(105, 80)).toBe('exceeded')

    const alerts: Array<{ userid: number; text: string }> = []
    setNotifySenderForTesting(async (userid, text) => {
      alerts.push({ userid, text })
      return true
    })

    // Non-admin cannot set budget
    const forbiddenBudget = await handleUpsertBudget(
      authRequest('http://localhost/apps/timesheet/api/budgets/2001', {
        method: 'PUT',
        token: 'tok-member',
        body: { projectName: '预算测试项目', budgetHours: 40 },
      }),
      '2001',
    )
    expect(forbiddenBudget.status).toBe(403)

    // Admin sets budget: 40h, warning at 80% (32h), owner = 1
    const okBudget = await handleUpsertBudget(
      authRequest('http://localhost/apps/timesheet/api/budgets/2001', {
        method: 'PUT',
        token: 'tok-admin',
        body: {
          projectName: '预算测试项目',
          budgetHours: 40,
          costRate: 200,
          billableRate: 400,
          alertThresholdPct: 80,
          ownerUserId: 1,
        },
      }),
      '2001',
    )
    expect(okBudget.status).toBe(200)

    // Log 32h -> hits 80% warning
    upsertTimeEntry(MEMBER_USER, {
      weekStart: '2026-12-21',
      projectId: 2001,
      projectName: '预算测试项目',
      taskId: 1,
      taskName: '核心开发',
      workDate: '2026-12-21',
      hours: 16,
      billable: true,
    })
    upsertTimeEntry(MEMBER_USER, {
      weekStart: '2026-12-21',
      projectId: 2001,
      projectName: '预算测试项目',
      taskId: 1,
      taskName: '核心开发',
      workDate: '2026-12-22',
      hours: 16,
      billable: true,
    })

    const rWarn1 = await checkAndNotifyProjectBudget(2001, null)
    expect(rWarn1.triggered).toBe(true)
    expect(rWarn1.level).toBe('warning')
    expect(alerts.length).toBe(1)
    expect(alerts[0].text).toContain('**【项目预算预警】')
    expect(alerts[0].text).toContain('"tab":"projects"')

    // Second check at 80% is deduplicated
    const rWarn2 = await checkAndNotifyProjectBudget(2001, null)
    expect(rWarn2.triggered).toBe(false)
    expect(alerts.length).toBe(1)

    // Log 10 more hours (total 42h -> 105% exceeded)
    upsertTimeEntry(MEMBER_USER, {
      weekStart: '2026-12-21',
      projectId: 2001,
      projectName: '预算测试项目',
      taskId: 1,
      taskName: '核心开发',
      workDate: '2026-12-23',
      hours: 10,
      billable: true,
    })
    const rExceed = await checkAndNotifyProjectBudget(2001, null)
    expect(rExceed.triggered).toBe(true)
    expect(rExceed.level).toBe('exceeded')
    expect(alerts.length).toBe(2)
    expect(alerts[1].text).toContain('**【项目预算超支】')

    // Verify project report merges budget, cost, revenue, and CSV columns
    const report = getProjectReport('2026-12-21', '2026-12-27')
    const p = report.projects.find((x) => x.projectId === 2001)!
    expect(p.budgetHours).toBe(40)
    expect(p.allTimeHours).toBe(42)
    expect(p.burnPct).toBe(105)
    expect(p.budgetStatus).toBe('exceeded')
    expect(p.estimatedCost).toBe(8400)
    expect(p.estimatedRevenue).toBe(16800)

    const signRes = await handleSignDownload(
      authRequest('http://localhost/apps/timesheet/api/downloads/sign', {
        method: 'POST',
        token: 'tok-admin',
        body: { type: 'projects', format: 'csv', range: 'custom', start: '2026-12-21', end: '2026-12-27' },
      }),
    )
    const signed = (await signRes.json()) as { downloadUrl: string }
    const dl = await handleShortDownload(
      authRequest(`http://localhost${signed.downloadUrl}`),
      signed.downloadUrl.split('/').pop()!,
    )
    const csv = await dl.text()
    expect(csv).toContain('预算工时(h)')
    expect(csv).toContain('105')
    expect(csv).toContain('8400')

    // Raise budget to 100h (42/100 = 42% < 80%) -> alert flags reset automatically
    upsertProjectBudget({
      projectId: '2001',
      projectName: '预算测试项目',
      budgetHours: 100,
      alertThresholdPct: 80,
      ownerUserId: 1,
    })
    const resetBudget = getProjectBudget('2001')!
    expect(resetBudget.alertWarnSentAt).toBeNull()
    expect(resetBudget.alertExceedSentAt).toBeNull()

    // Delete budget
    const delRes = await handleDeleteBudget(
      authRequest('http://localhost/apps/timesheet/api/budgets/2001', {
        method: 'DELETE',
        token: 'tok-admin',
      }),
      '2001',
    )
    expect(delRes.status).toBe(200)
    expect(getProjectBudget('2001')).toBeNull()
  })

  it('ranks suggested tasks by relevance, flags duplicates, and imports idempotently', async () => {
    const weekStart = '2026-12-21'
    // Pre-existing row in week
    upsertTimeEntry(MEMBER_USER, {
      weekStart,
      projectId: 1001,
      projectName: '项目A',
      taskId: 901,
      taskName: '已在周表中的任务',
      workDate: '2026-12-21',
      hours: 2,
    })

    const sheet = buildWeeklyTimesheetResponse(MEMBER_USER, weekStart)
    const suggested = buildSuggestedTasks({
      currentUserId: MEMBER_USER.userid,
      weekStart,
      existingRows: sheet.rows,
      rawTasks: [
        {
          id: 901,
          name: '已在周表中的任务',
          projectId: 1001,
          projectName: '项目A',
          completeAt: null,
          updatedAt: '2026-12-22 10:00:00',
          startAt: null,
          endAt: null,
          userIds: [MEMBER_USER.userid],
        },
        {
          id: 902,
          name: '他人已完成的历史任务',
          projectId: 1002,
          projectName: '项目B',
          completeAt: '2026-12-10 18:00:00',
          updatedAt: '2026-12-10 18:00:00',
          startAt: null,
          endAt: null,
          userIds: [999],
        },
        {
          id: 903,
          name: '我负责且本周更新截止的重点任务',
          projectId: 1001,
          projectName: '项目A',
          completeAt: null,
          updatedAt: '2026-12-22 11:00:00',
          startAt: '2026-12-21 09:00:00',
          endAt: '2026-12-25 18:00:00',
          userIds: [MEMBER_USER.userid],
        },
      ],
    })

    // 903 should rank #1 (unimported + assigned + incomplete + updated & due this week)
    expect(suggested[0].taskId).toBe(903)
    expect(suggested[0].alreadyInWeek).toBe(false)
    expect(suggested[0].reasonTags).toContain('updated_this_week')
    expect(suggested[0].reasonTags).toContain('due_this_week')
    expect(suggested[0].reasonTags).toContain('assigned_to_me')

    // 901 should be flagged alreadyInWeek and sorted after unimported tasks
    const item901 = suggested.find((x) => x.taskId === 901)!
    expect(item901.alreadyInWeek).toBe(true)

    // Batch import 903 (with 2h default) + 901 (0h -> skipped as already exists)
    const importRes = await handleImportTasks(
      authRequest('http://localhost/apps/timesheet/api/timesheet/import-tasks', {
        method: 'POST',
        token: 'tok-member',
        body: {
          weekStart,
          items: [
            {
              projectId: 1001,
              projectName: '项目A',
              taskId: 903,
              taskTitle: '我负责且本周更新截止的重点任务',
              billable: true,
              defaultDay: '2026-12-22',
              defaultHours: 2,
            },
            {
              projectId: 1001,
              projectName: '项目A',
              taskId: 901,
              taskTitle: '已在周表中的任务',
              billable: true,
              defaultHours: 0,
            },
          ],
        },
      }),
    )
    expect(importRes.status).toBe(200)
    const imported = (await importRes.json()) as {
      importedCount: number
      skippedCount: number
      timesheet: { rows: Array<unknown>; totalHours: number }
    }
    expect(imported.importedCount).toBe(1)
    expect(imported.skippedCount).toBe(1)
    expect(imported.timesheet.rows.length).toBe(2)
    expect(imported.timesheet.totalHours).toBe(4) // 2h existing + 2h imported
  })

  it('allows batch importing up to 100 tasks (e.g. 60 suggested tasks) and rejects >100', async () => {
    const weekStart = '2026-12-21'
    const batch60 = Array.from({ length: 60 }, (_, idx) => ({
      projectId: 1001,
      projectName: '项目A',
      taskId: 8000 + idx,
      taskTitle: `批量导入任务 #${idx + 1}`,
      billable: true,
      defaultHours: 0,
    }))

    const ok60 = await handleImportTasks(
      authRequest('http://localhost/apps/timesheet/api/timesheet/import-tasks', {
        method: 'POST',
        token: 'tok-member',
        body: { weekStart, items: batch60 },
      }),
    )
    expect(ok60.status).toBe(200)
    const data60 = (await ok60.json()) as { importedCount: number }
    expect(data60.importedCount).toBe(60)

    const batch101 = Array.from({ length: 101 }, (_, idx) => ({
      projectId: 1001,
      projectName: '项目A',
      taskId: 9000 + idx,
      taskTitle: `超限任务 #${idx + 1}`,
      billable: true,
      defaultHours: 0,
    }))
    const fail101 = await handleImportTasks(
      authRequest('http://localhost/apps/timesheet/api/timesheet/import-tasks', {
        method: 'POST',
        token: 'tok-member',
        body: { weekStart, items: batch101 },
      }),
    )
    expect(fail101.status).toBe(400)
  })

  it('resolves department owner approver (member -> direct owner, owner -> parent owner, none -> fallback)', () => {
    const allDepts = [
      { id: 1, name: '研发中心', parentId: 0, ownerUserId: 10 },
      { id: 2, name: '前端组', parentId: 1, ownerUserId: 20 },
      { id: 3, name: '独立小组', parentId: 0, ownerUserId: 30 },
    ]

    // 1. 普通成员（userid=201）属于前端组 -> 直属审批人 20
    const rMember = resolveDepartmentApprover({
      submitterUserId: 201,
      userDepartments: [allDepts[1]],
      allDepartments: allDepts,
    })
    expect(rMember).toEqual({ approverUserId: 20, departmentName: '前端组' })

    // 2. 前端组负责人（userid=20）本人提交 -> 向上查找上级部门研发中心负责人 10
    const rOwner = resolveDepartmentApprover({
      submitterUserId: 20,
      userDepartments: [allDepts[1]],
      allDepartments: allDepts,
    })
    expect(rOwner).toEqual({ approverUserId: 10, departmentName: '前端组' })

    // 3. 顶级部门负责人（userid=30）无上级 -> 回退 null（由全局管理员审批）
    const rTop = resolveDepartmentApprover({
      submitterUserId: 30,
      userDepartments: [allDepts[2]],
      allDepartments: allDepts,
    })
    expect(rTop).toEqual({ approverUserId: null, departmentName: '独立小组' })

    // 4. 无所属部门 -> 回退 null
    const rNone = resolveDepartmentApprover({
      submitterUserId: 201,
      userDepartments: [],
      allDepartments: allDepts,
    })
    expect(rNone).toEqual({ approverUserId: null, departmentName: '' })
  })

  it('enforces department approver RBAC and blocks unauthorized review with 403', async () => {
    const DEPT_OWNER = {
      userid: 301,
      nickname: '李主管',
      email: 'lead@test.local',
      avatar: '',
      identity: [],
    }
    const OTHER_OWNER = {
      userid: 302,
      nickname: '王主管',
      email: 'other@test.local',
      avatar: '',
      identity: [],
    }
    setTokenVerifierForTesting(async (token) => {
      if (token === 'tok-admin') return ADMIN_USER
      if (token === 'tok-member') return MEMBER_USER
      if (token === 'tok-lead') return DEPT_OWNER
      if (token === 'tok-other') return OTHER_OWNER
      return null
    })

    const weekStart = '2026-12-21'
    upsertTimeEntry(MEMBER_USER, {
      weekStart,
      projectId: 1001,
      projectName: '研发项目',
      taskId: 1,
      taskName: '功能开发',
      workDate: '2026-12-21',
      hours: 8,
    })
    submitTimesheet(MEMBER_USER, weekStart, {
      approverUserId: DEPT_OWNER.userid,
      departmentName: '前端组',
    })
    const sheetId = `ts_${MEMBER_USER.userid}_${weekStart}`

    // 未被指派且非管理员的王主管访问列表与审批均返回 403
    const otherList = await handleListApprovals(
      authRequest('http://localhost/apps/timesheet/api/approvals', {
        token: 'tok-other',
      }),
    )
    expect(otherList.status).toBe(403)

    const otherApprove = await handleReviewApproval(
      authRequest(`http://localhost/apps/timesheet/api/approvals/${sheetId}/approve`, {
        method: 'POST',
        token: 'tok-other',
      }),
      sheetId,
      'approve',
    )
    expect(otherApprove.status).toBe(403)

    // 被指派的李主管可查看列表并审批通过该直属周报
    const leadList = await handleListApprovals(
      authRequest('http://localhost/apps/timesheet/api/approvals', {
        token: 'tok-lead',
      }),
    )
    expect(leadList.status).toBe(200)
    const leadData = (await leadList.json()) as {
      items: Array<{ timesheet: { id: string; departmentName: string } }>
    }
    expect(leadData.items.length).toBe(1)
    expect(leadData.items[0].timesheet.departmentName).toBe('前端组')

    const leadApprove = await handleReviewApproval(
      authRequest(`http://localhost/apps/timesheet/api/approvals/${sheetId}/approve`, {
        method: 'POST',
        token: 'tok-lead',
      }),
      sheetId,
      'approve',
    )
    expect(leadApprove.status).toBe(200)
  })

  it('calibrates weekly capacity with holidays/makeup workdays and scales reminder threshold', async () => {
    // 1. 纯函数测试：含 2 天节假日 -> 40h 折算为 24h
    const cal2Holidays = calculateEffectiveWeeklyCapacity({
      weekStart: '2026-01-01', // Mon 2025-12-29 ~ Sun 2026-01-04
      baseWeeklyCapacity: 40,
      overrides: [
        { date: '2026-01-01', kind: 'holiday', name: '元旦', hours: 0, createdBy: 1, updatedAt: '' },
        { date: '2026-01-02', kind: 'holiday', name: '元旦调休', hours: 0, createdBy: 1, updatedAt: '' },
      ],
    })
    expect(cal2Holidays.effectiveWeeklyCapacity).toBe(24)
    expect(cal2Holidays.holidayCount).toBe(2)

    // 2. 含 2 天节假日 + 1 天周日补班 -> 40 - 16 + 8 = 32h
    const calMixed = calculateEffectiveWeeklyCapacity({
      weekStart: '2026-01-01',
      baseWeeklyCapacity: 40,
      overrides: [
        { date: '2026-01-01', kind: 'holiday', name: '元旦', hours: 0, createdBy: 1, updatedAt: '' },
        { date: '2026-01-02', kind: 'holiday', name: '元旦调休', hours: 0, createdBy: 1, updatedAt: '' },
        { date: '2026-01-04', kind: 'workday', name: '元旦补班', hours: 8, createdBy: 1, updatedAt: '' },
      ],
    })
    expect(calMixed.effectiveWeeklyCapacity).toBe(32)
    expect(calMixed.holidayCount).toBe(2)
    expect(calMixed.makeupWorkdayCount).toBe(1)

    // 3. 漏填提醒阈值按比例折算：baseMin=32h，有效容量 24h / 40h -> 19.2h
    expect(scaleMinHoursForWeek(32, 24, 40)).toBe(19.2)
    expect(scaleMinHoursForWeek(32, 0, 40)).toBe(0)

    // 4. 非管理员无法写日历（403），管理员可导入 2026 预置
    const forbiddenCal = await handleUpsertCalendar(
      authRequest('http://localhost/apps/timesheet/api/calendar', {
        method: 'PUT',
        token: 'tok-member',
        body: { date: '2026-05-01', kind: 'holiday', name: '劳动节' },
      }),
    )
    expect(forbiddenCal.status).toBe(403)

    const presetRes = await handlePresetCalendar(
      authRequest('http://localhost/apps/timesheet/api/calendar/preset', {
        method: 'POST',
        token: 'tok-admin',
      }),
    )
    expect(presetRes.status).toBe(200)

    // 5. 整周全休（2026-02-16 ~ 2026-02-20 春节 5 天全休）自动跳过漏填提醒 & 负荷不误报偏低
    upsertTimeEntry(MEMBER_USER, {
      weekStart: '2026-02-16',
      projectId: 1001,
      projectName: '研发',
      taskId: 1,
      taskName: '值班',
      workDate: '2026-02-16',
      hours: 0,
      keepZeroRow: true,
    })
    const wlHoliday = getWorkloadReport('2026-02-16')
    expect(wlHoliday.capacity).toBe(0)
    expect(wlHoliday.holidayCount).toBe(5)
    expect(wlHoliday.members[0].workloadStatus).toBe('normal')

    saveReminderConfig({
      enabled: true,
      dayOfWeek: 5,
      time: '17:00',
      minHours: 32,
      lastSentWeek: null,
    })
    // 2026-02-20 是春节周五 17:00
    const resHolidayWeek = await runReminderCheck(new Date(2026, 1, 20, 17, 0, 0))
    expect(resHolidayWeek.due).toBe(false)
    expect(resHolidayWeek.skippedReason).toBe('holiday_week')

    // 6. 部分放假周（2026-12-21 周内放假 2 天 -> 有效容量 24h，阈值折算 19.2h）
    upsertCalendarOverride({ date: '2026-12-24', kind: 'holiday', name: '假1', hours: 0 })
    upsertCalendarOverride({ date: '2026-12-25', kind: 'holiday', name: '假2', hours: 0 })
    const sheetCal = buildWeeklyTimesheetResponse(MEMBER_USER, '2026-12-21')
    expect(sheetCal.weeklyCapacity).toBe(24)
    expect(sheetCal.holidayCount).toBe(2)
  })

  it('exports native .xlsx Excel workbook with PK zip header, 2 sheets, and accurate data', async () => {
    const weekStart = '2026-12-21'
    upsertProjectBudget({
      projectId: '3001',
      projectName: 'Excel导出项目',
      budgetHours: 40,
      costRate: 250,
      billableRate: 500,
      alertThresholdPct: 80,
      ownerUserId: 1,
    })
    upsertTimeEntry(MEMBER_USER, {
      weekStart,
      projectId: 3001,
      projectName: 'Excel导出项目',
      taskId: 77,
      taskName: '导出模块研发',
      workDate: '2026-12-22',
      hours: 8,
      billable: true,
      note: '完成工作簿生成',
    })
    submitTimesheet(MEMBER_USER, weekStart, {
      approverUserId: 1,
      departmentName: '平台研发部',
    })

    // 默认导出 xlsx
    const signRes = await handleSignDownload(
      authRequest('http://localhost/apps/timesheet/api/downloads/sign', {
        method: 'POST',
        token: 'tok-admin',
        body: {
          type: 'projects',
          range: 'custom',
          start: '2026-12-21',
          end: '2026-12-27',
        },
      }),
    )
    expect(signRes.status).toBe(200)
    const signed = (await signRes.json()) as {
      downloadUrl: string
      filename: string
      format: string
    }
    expect(signed.format).toBe('xlsx')
    expect(signed.filename).toBe('timesheet-report-2026-12-21_2026-12-27.xlsx')

    const dlRes = await handleShortDownload(
      authRequest(`http://localhost${signed.downloadUrl}`),
      signed.downloadUrl.split('/').pop()!,
    )
    expect(dlRes.status).toBe(200)
    expect(dlRes.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )

    const buf = new Uint8Array(await dlRes.arrayBuffer())
    // PK Zip magic header: 0x50 0x4b
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)

    const mod = (await import('xlsx')) as unknown as Record<string, unknown>
    const XLSX = (mod.default ?? mod) as typeof import('xlsx')
    const wb = XLSX.read(buf, { type: 'array' })

    expect(wb.SheetNames).toEqual(['工时明细', '项目与成员汇总'])

    const detailRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      wb.Sheets['工时明细'],
    )
    expect(detailRows.length).toBe(1)
    expect(detailRows[0]['项目']).toBe('Excel导出项目')
    expect(detailRows[0]['部门']).toBe('平台研发部')
    expect(detailRows[0]['工时(h)']).toBe(8)
    expect(detailRows[0]['周报状态']).toBe('待审批')
    expect(String(detailRows[0]['费率/成本'])).toContain('250元/h')

    const summaryRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      wb.Sheets['项目与成员汇总'],
    )
    expect(summaryRows.length).toBe(2) // 1 项目汇总 + 1 成员汇总
    expect(summaryRows[0]['维度']).toBe('项目汇总')
    expect(summaryRows[0]['名称']).toBe('Excel导出项目')
    expect(summaryRows[0]['预算执行率(%)']).toBe('20%')
    expect(summaryRows[1]['维度']).toBe('成员汇总')
    expect(summaryRows[1]['名称']).toBe(MEMBER_USER.nickname)
  })
})
