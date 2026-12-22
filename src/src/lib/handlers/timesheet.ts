import { z } from 'zod'
import {
  badRequest,
  notFound,
  readJson,
  requireAdmin,
  requireUser,
  tokenFrom,
} from '#/lib/auth'
import {
  getLast30DaysRange,
  getMonthRange,
  getWeekEnd,
  getWeekStart,
  isValidYmd,
  todayYmd,
} from '#/lib/dates'
import {
  ensureBot,
  listDooTaskProjects,
  listDooTaskProjectTasks,
  notifyAdminsOnSubmit,
  notifyOwnerOnReview,
  syncAdminBadges,
} from '#/lib/dootask-server'
import {
  buildCsv,
  consumeShortDownload,
  createShortDownload,
} from '#/lib/downloads'
import { sendTestReminder } from '#/lib/reminder-job'
import {
  getBotConfig,
  getReminderConfig,
  getWeeklyCapacity,
  saveReminderConfig,
} from '#/lib/repo/settings'
import {
  buildWeeklyTimesheetResponse,
  cancelRunningTimer,
  copyPreviousWeekRows,
  countPendingApprovals,
  deleteTimesheetRow,
  getProjectReport,
  getRunningTimer,
  getWorkloadReport,
  listApprovals,
  reviewTimesheet,
  startRunningTimer,
  stopRunningTimer,
  submitTimesheet,
  upsertTimeEntry,
  withdrawTimesheet,
} from '#/lib/repo/timesheet'

const APP_VERSION = process.env.TIMESHEET_VERSION || '0.1.0'

export async function handleHealth(): Promise<Response> {
  return Response.json({
    status: 'ok',
    app: 'timesheet',
    version: APP_VERSION,
  })
}

export async function handleGetMe(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const token = tokenFrom(request)
  // 管理员首次访问时顺带异步预热机器人并同步角标，不阻塞响应
  if (auth.isAdmin && token && !getBotConfig().token) {
    void ensureBot(token).catch(() => {})
  }

  return Response.json({
    user: auth,
    version: APP_VERSION,
    weeklyCapacity: getWeeklyCapacity(),
    pendingApprovalsCount: auth.isAdmin ? countPendingApprovals() : 0,
    botReady: Boolean(getBotConfig().token),
  })
}

export async function handleListProjects(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const items = await listDooTaskProjects(tokenFrom(request))
  return Response.json({ items })
}

export async function handleListProjectTasks(
  request: Request,
  projectIdRaw: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const projectId = Number.parseInt(projectIdRaw, 10)
  if (!Number.isInteger(projectId) || projectId <= 0) {
    return badRequest('无效的项目 ID')
  }

  const items = await listDooTaskProjectTasks(tokenFrom(request), projectId)
  return Response.json({ items })
}

// ==================== 计时器 ====================

export async function handleGetTimer(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const timer = getRunningTimer(auth.userid)
  return Response.json({ timer })
}

const startTimerSchema = z.object({
  projectId: z.coerce.number().int().min(0).default(0),
  projectName: z.string().trim().min(1, '请选择或填写项目名称').max(120),
  taskId: z.coerce.number().int().min(0).default(0),
  taskName: z.string().trim().min(1, '请选择或填写任务名称').max(200),
  note: z.string().max(500).optional().default(''),
  billable: z.boolean().optional().default(true),
})

export async function handleStartTimer(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = startTimerSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '参数无效')
  }

  try {
    const timer = startRunningTimer(auth, parsed.data)
    return Response.json({ timer }, { status: 201 })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '启动计时失败')
  }
}

export async function handleStopTimer(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = (await readJson<{ note?: string; billable?: boolean }>(request)) ?? {}
  try {
    const result = stopRunningTimer(auth, {
      note: typeof body.note === 'string' ? body.note : undefined,
      billable: typeof body.billable === 'boolean' ? body.billable : undefined,
    })
    return Response.json(result)
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '停止计时失败')
  }
}

export async function handleCancelTimer(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const cancelled = cancelRunningTimer(auth.userid)
  return Response.json({ cancelled })
}

// ==================== 周工时网格 ====================

export async function handleGetTimesheet(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const url = new URL(request.url)
  const weekParam = url.searchParams.get('week') || undefined
  if (weekParam && !isValidYmd(weekParam)) {
    return badRequest('无效的日期参数 week（格式需为 YYYY-MM-DD）')
  }

  const data = buildWeeklyTimesheetResponse(auth, weekParam)
  return Response.json(data)
}

const upsertEntrySchema = z.object({
  weekStart: z.string().optional(),
  projectId: z.coerce.number().int().min(0).default(0),
  projectName: z.string().trim().min(1, '请填写项目名称').max(120),
  taskId: z.coerce.number().int().min(0).default(0),
  taskName: z.string().trim().min(1, '请填写任务名称').max(200),
  workDate: z.string().refine(isValidYmd, '无效的工作日期'),
  hours: z.coerce.number().min(0).max(24),
  billable: z.boolean().optional().default(true),
  note: z.string().max(500).optional().default(''),
  keepZeroRow: z.boolean().optional().default(false),
})

export async function handleUpsertEntry(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = upsertEntrySchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '参数无效')
  }

  try {
    const entry = upsertTimeEntry(auth, parsed.data)
    const weekStart = getWeekStart(parsed.data.weekStart || parsed.data.workDate)
    const sheet = buildWeeklyTimesheetResponse(auth, weekStart)
    return Response.json({ entry, timesheet: sheet })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '保存工时失败')
  }
}

const deleteRowSchema = z.object({
  weekStart: z.string().refine(isValidYmd, '无效的周起始日期'),
  projectId: z.coerce.number().int().min(0).default(0),
  projectName: z.string().trim().min(1),
  taskId: z.coerce.number().int().min(0).default(0),
  taskName: z.string().trim().min(1),
})

export async function handleDeleteRow(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = deleteRowSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '参数无效')
  }

  try {
    const deleted = deleteTimesheetRow(auth, parsed.data)
    const sheet = buildWeeklyTimesheetResponse(auth, parsed.data.weekStart)
    return Response.json({ deleted, timesheet: sheet })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '删除工时行失败')
  }
}

export async function handleCopyPreviousWeek(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson<{ weekStart?: string }>(request)
  const weekStart = body?.weekStart
  if (!weekStart || !isValidYmd(weekStart)) {
    return badRequest('缺少有效的 weekStart 参数')
  }

  try {
    const { copiedCount } = copyPreviousWeekRows(auth, weekStart)
    const sheet = buildWeeklyTimesheetResponse(auth, weekStart)
    return Response.json({ copiedCount, timesheet: sheet })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '复制上周排期失败')
  }
}

export async function handleSubmitTimesheet(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson<{ weekStart?: string }>(request)
  const weekStart = body?.weekStart || getWeekStart(todayYmd())
  if (!isValidYmd(weekStart)) {
    return badRequest('无效的 weekStart 参数')
  }

  try {
    const { timesheet, totalHours } = submitTimesheet(auth, weekStart)
    const token = tokenFrom(request)
    void notifyAdminsOnSubmit({
      submitterId: auth.userid,
      submitterName: auth.nickname,
      weekStart: timesheet.weekStart,
      totalHours,
      operatorToken: token,
    }).catch(() => {})

    const data = buildWeeklyTimesheetResponse(auth, timesheet.weekStart)
    return Response.json({ timesheet: data })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '提交周报失败')
  }
}

export async function handleWithdrawTimesheet(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson<{ weekStart?: string }>(request)
  const weekStart = body?.weekStart || getWeekStart(todayYmd())
  if (!isValidYmd(weekStart)) {
    return badRequest('无效的 weekStart 参数')
  }

  try {
    const updated = withdrawTimesheet(auth, weekStart)
    void syncAdminBadges().catch(() => {})
    const data = buildWeeklyTimesheetResponse(auth, updated.weekStart)
    return Response.json({ timesheet: data })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '撤回周报失败')
  }
}

// ==================== 审批中心（仅管理员） ====================

export async function handleListApprovals(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const url = new URL(request.url)
  const status = url.searchParams.get('status') || undefined
  const week = url.searchParams.get('week') || undefined
  if (week && !isValidYmd(week)) {
    return badRequest('无效的 week 参数')
  }

  const items = listApprovals({ status, weekStart: week })
  return Response.json({
    items,
    pendingCount: countPendingApprovals(),
  })
}

export async function handleReviewApproval(
  request: Request,
  id: string,
  action: 'approve' | 'reject' | 'unlock',
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const body =
    action === 'reject'
      ? await readJson<{ reason?: string }>(request)
      : undefined

  try {
    const updated = reviewTimesheet(id, auth, action, body?.reason)
    const token = tokenFrom(request)
    void notifyOwnerOnReview({
      ownerId: updated.userid,
      reviewerName: auth.nickname,
      weekStart: updated.weekStart,
      action,
      reason: body?.reason,
      operatorToken: token,
    }).catch(() => {})

    return Response.json({
      timesheet: updated,
      pendingCount: countPendingApprovals(),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : '审批操作失败'
    if (msg.includes('不存在')) return notFound(msg)
    return badRequest(msg)
  }
}

const batchApprovalSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, '请至少选择一条周报'),
  action: z.enum(['approve', 'reject']),
  reason: z.string().optional(),
})

export async function handleBatchApprovals(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = batchApprovalSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '参数无效')
  }

  if (parsed.data.action === 'reject' && !(parsed.data.reason ?? '').trim()) {
    return badRequest('批量驳回时必须填写驳回原因')
  }

  const token = tokenFrom(request)
  let succeeded = 0
  const errors: Array<{ id: string; error: string }> = []

  for (const id of parsed.data.ids) {
    try {
      const updated = reviewTimesheet(
        id,
        auth,
        parsed.data.action,
        parsed.data.reason,
      )
      succeeded += 1
      void notifyOwnerOnReview({
        ownerId: updated.userid,
        reviewerName: auth.nickname,
        weekStart: updated.weekStart,
        action: parsed.data.action,
        reason: parsed.data.reason,
        operatorToken: token,
      }).catch(() => {})
    } catch (err) {
      errors.push({
        id,
        error: err instanceof Error ? err.message : '处理失败',
      })
    }
  }

  return Response.json({
    succeeded,
    failed: errors.length,
    errors,
    pendingCount: countPendingApprovals(),
  })
}

// ==================== 负荷看板与跨项目报表 ====================

export async function handleGetWorkloadReport(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const url = new URL(request.url)
  const week = url.searchParams.get('week') || getWeekStart(todayYmd())
  if (!isValidYmd(week)) {
    return badRequest('无效的 week 参数')
  }

  const report = getWorkloadReport(week, auth.isAdmin ? undefined : auth.userid)
  return Response.json({ ...report, scope: auth.isAdmin ? 'team' : 'self' })
}

function resolveDateRange(params: {
  range?: string | null
  start?: string | null
  end?: string | null
}): { start: string; end: string } | null {
  const range = params.range || '30d'
  if (range === 'week') {
    const start = getWeekStart(todayYmd())
    return { start, end: getWeekEnd(start) }
  }
  if (range === 'month') {
    return getMonthRange()
  }
  if (range === 'custom') {
    if (
      params.start &&
      params.end &&
      isValidYmd(params.start) &&
      isValidYmd(params.end) &&
      params.start <= params.end
    ) {
      return { start: params.start, end: params.end }
    }
    return null
  }
  return getLast30DaysRange()
}

export async function handleGetProjectsReport(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const url = new URL(request.url)
  const resolved = resolveDateRange({
    range: url.searchParams.get('range'),
    start: url.searchParams.get('start'),
    end: url.searchParams.get('end'),
  })
  if (!resolved) {
    return badRequest('无效的日期区间参数')
  }

  const report = getProjectReport(
    resolved.start,
    resolved.end,
    auth.isAdmin ? undefined : auth.userid,
  )
  return Response.json({ ...report, scope: auth.isAdmin ? 'team' : 'self' })
}

// ==================== CSV 一次性短链导出 ====================

const signDownloadSchema = z.object({
  type: z.enum(['workload', 'projects', 'timesheet']),
  week: z.string().optional(),
  range: z.string().optional(),
  start: z.string().optional(),
  end: z.string().optional(),
})

export async function handleSignDownload(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = signDownloadSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest('无效的导出参数')
  }

  const { type, week, range, start, end } = parsed.data
  let csv = ''
  let filename = 'timesheet-export.csv'

  if (type === 'workload') {
    const targetWeek = week && isValidYmd(week) ? week : getWeekStart(todayYmd())
    const report = getWorkloadReport(
      targetWeek,
      auth.isAdmin ? undefined : auth.userid,
    )
    const statusLabel: Record<string, string> = {
      low: '偏低',
      normal: '正常',
      saturated: '饱和',
      overloaded: '超载',
    }
    csv = buildCsv(
      ['成员', '周起始日', '已填工时(h)', '可计费工时(h)', '周容量(h)', '负荷率(%)', '负荷状态', '周报状态'],
      report.members.map((m) => [
        m.userName,
        m.weekStart,
        m.totalHours,
        m.billableHours,
        m.capacity,
        m.utilizationPct,
        statusLabel[m.workloadStatus] || m.workloadStatus,
        m.status,
      ]),
    )
    filename = `workload-${report.weekStart}.csv`
  } else if (type === 'projects') {
    const resolved = resolveDateRange({ range, start, end })
    if (!resolved) return badRequest('无效的导出日期区间')
    const report = getProjectReport(
      resolved.start,
      resolved.end,
      auth.isAdmin ? undefined : auth.userid,
    )
    csv = buildCsv(
      ['项目名称', '统计区间', '总工时(h)', '折合人天(8h/天)', '可计费工时(h)', '不可计费工时(h)', '可计费占比(%)', '参与人数'],
      report.projects.map((p) => [
        p.projectName,
        `${report.startDate} ~ ${report.endDate}`,
        p.totalHours,
        p.manDays,
        p.billableHours,
        p.nonBillableHours,
        p.billablePct,
        p.memberCount,
      ]),
    )
    filename = `projects-report-${report.startDate}_${report.endDate}.csv`
  } else {
    const targetWeek = week && isValidYmd(week) ? week : getWeekStart(todayYmd())
    const sheet = buildWeeklyTimesheetResponse(auth, targetWeek)
    csv = buildCsv(
      ['成员', '日期', '项目', '任务', '工时(h)', '可计费', '备注'],
      sheet.entries.map((e) => [
        sheet.timesheet.userName,
        e.workDate,
        e.projectName,
        e.taskName,
        e.hours,
        e.billable ? '是' : '否',
        e.note,
      ]),
    )
    filename = `timesheet-${sheet.weekStart}.csv`
  }

  const token = createShortDownload({
    filename,
    contentType: 'text/csv; charset=utf-8',
    content: csv,
  })

  return Response.json({
    downloadUrl: `/apps/timesheet/api/downloads/${token}`,
    filename,
    expiresIn: 60,
  })
}

export async function handleShortDownload(
  _request: Request,
  token: string,
): Promise<Response> {
  const payload = consumeShortDownload(token)
  if (!payload) {
    return Response.json(
      { error: '下载链接无效或已过期，请重新点击导出', code: 'DOWNLOAD_EXPIRED' },
      { status: 410 },
    )
  }

  return new Response(payload.content, {
    status: 200,
    headers: {
      'Content-Type': payload.contentType,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(payload.filename)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  })
}

// ==================== 漏填提醒配置（仅管理员） ====================

export async function handleGetReminderSettings(
  request: Request,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  return Response.json({
    config: getReminderConfig(),
    botReady: Boolean(getBotConfig().token),
  })
}

const reminderSchema = z.object({
  enabled: z.boolean(),
  dayOfWeek: z.coerce.number().int().min(1).max(7),
  time: z.string().regex(/^\d{2}:\d{2}$/, '时间格式需为 HH:mm'),
  minHours: z.coerce.number().min(0).max(168),
})

export async function handleSaveReminderSettings(
  request: Request,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = reminderSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '参数无效')
  }

  const token = tokenFrom(request)
  if (parsed.data.enabled && token && !getBotConfig().token) {
    await ensureBot(token).catch(() => {})
  }

  const config = saveReminderConfig(parsed.data)
  return Response.json({
    config,
    botReady: Boolean(getBotConfig().token),
  })
}

export async function handleSendTestReminder(
  request: Request,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const sent = await sendTestReminder({
    userid: auth.userid,
    operatorToken: tokenFrom(request),
  })
  return Response.json({
    sent,
    botReady: Boolean(getBotConfig().token),
  })
}
