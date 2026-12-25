import { z } from 'zod'
import {
  badRequest,
  forbidden,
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
  checkAndNotifyProjectBudget,
  ensureBot,
  listDooTaskProjects,
  listDooTaskProjectTasks,
  listDooTaskRecentTasks,
  listUserDepartments,
  notifyAdminsOnSubmit,
  notifyOwnerOnReview,
  resolveSubmitterApprover,
  syncAdminBadges,
} from '#/lib/dootask-server'
import {
  deleteProjectBudget,
  listProjectBudgets,
  upsertProjectBudget,
} from '#/lib/repo/budgets'
import {
  deleteCalendarOverride,
  importPreset2026Calendar,
  listCalendarOverrides,
  upsertCalendarOverride,
} from '#/lib/repo/calendar'
import {
  XLSX_MIME,
  buildCsv,
  buildXlsxWorkbook,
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
  buildSuggestedTasks,
  buildWeeklyTimesheetResponse,
  cancelRunningTimer,
  copyPreviousWeekRows,
  countPendingApprovals,
  deleteTimesheetRow,
  getProjectReport,
  getRunningTimer,
  getTimesheetById,
  getWorkloadReport,
  hasAssignedApprovals,
  importTasksToWeek,
  listApprovals,
  listExportDetailRows,
  reviewTimesheet,
  startRunningTimer,
  stopRunningTimer,
  submitTimesheet,
  upsertTimeEntry,
  withdrawTimesheet,
} from '#/lib/repo/timesheet'
import type { AuthUser, DepartmentLite } from '#/lib/types'

const APP_VERSION = process.env.TIMESHEET_VERSION || '0.3.1'

async function resolveApproverContext(
  auth: AuthUser,
  token: string | null,
): Promise<{
  isApprover: boolean
  managedDepartments: Array<DepartmentLite>
}> {
  const userDepts = await listUserDepartments(token)
  const managedDepartments = userDepts.filter(
    (d) => d.ownerUserId === auth.userid,
  )
  const isApprover =
    auth.isAdmin ||
    managedDepartments.length > 0 ||
    hasAssignedApprovals(auth.userid)
  return { isApprover, managedDepartments }
}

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

  const { isApprover, managedDepartments } = await resolveApproverContext(
    auth,
    token,
  )
  const pendingApprovalsCount = auth.isAdmin
    ? countPendingApprovals()
    : isApprover
      ? countPendingApprovals(auth.userid)
      : 0

  return Response.json({
    user: auth,
    version: APP_VERSION,
    weeklyCapacity: getWeeklyCapacity(),
    isApprover,
    managedDepartments,
    pendingApprovalsCount,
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
    if (result.entry.projectId > 0 && result.addedHours > 0) {
      void checkAndNotifyProjectBudget(
        result.entry.projectId,
        tokenFrom(request),
      ).catch(() => {})
    }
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
    if (parsed.data.projectId > 0 && parsed.data.hours > 0) {
      void checkAndNotifyProjectBudget(
        parsed.data.projectId,
        tokenFrom(request),
      ).catch(() => {})
    }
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
    const token = tokenFrom(request)
    const resolvedApprover = await resolveSubmitterApprover(token, auth.userid)
    const { timesheet, totalHours } = submitTimesheet(
      auth,
      weekStart,
      resolvedApprover,
    )
    void notifyAdminsOnSubmit({
      submitterId: auth.userid,
      submitterName: auth.nickname,
      weekStart: timesheet.weekStart,
      totalHours,
      approverUserId: resolvedApprover.approverUserId,
      departmentName: resolvedApprover.departmentName,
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

// ==================== 审批中心（全局管理员 + 部门负责人） ====================

export async function handleListApprovals(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const token = tokenFrom(request)
  const { isApprover } = await resolveApproverContext(auth, token)
  if (!isApprover) return forbidden('仅管理员或部门负责人可查看审批列表')

  const url = new URL(request.url)
  const status = url.searchParams.get('status') || undefined
  const week = url.searchParams.get('week') || undefined
  const scopeParam = url.searchParams.get('scope') || 'all'
  if (week && !isValidYmd(week)) {
    return badRequest('无效的 week 参数')
  }

  const filterApproverId = auth.isAdmin
    ? scopeParam === 'mine'
      ? auth.userid
      : undefined
    : auth.userid

  const items = listApprovals({
    status,
    weekStart: week,
    approverUserId: filterApproverId,
  })
  const pendingCount = auth.isAdmin
    ? countPendingApprovals()
    : countPendingApprovals(auth.userid)

  return Response.json({
    items,
    pendingCount,
    canViewAll: auth.isAdmin,
  })
}

export async function handleReviewApproval(
  request: Request,
  id: string,
  action: 'approve' | 'reject' | 'unlock',
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const token = tokenFrom(request)
  const { isApprover } = await resolveApproverContext(auth, token)
  if (!isApprover) return forbidden('您无权执行审批操作')

  const target = getTimesheetById(id)
  if (!target) return notFound('周报记录不存在')

  if (!auth.isAdmin && target.approverUserId !== auth.userid) {
    return forbidden('您无权审批非本人直属负责成员的周报')
  }

  const body =
    action === 'reject'
      ? await readJson<{ reason?: string }>(request)
      : undefined

  try {
    const updated = reviewTimesheet(id, auth, action, body?.reason)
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
      pendingCount: auth.isAdmin
        ? countPendingApprovals()
        : countPendingApprovals(auth.userid),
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
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const token = tokenFrom(request)
  const { isApprover } = await resolveApproverContext(auth, token)
  if (!isApprover) return forbidden('您无权执行批量审批操作')

  const body = await readJson(request)
  const parsed = batchApprovalSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '参数无效')
  }

  if (parsed.data.action === 'reject' && !(parsed.data.reason ?? '').trim()) {
    return badRequest('批量驳回时必须填写驳回原因')
  }

  // 非全局管理员批量审批前先校验所有勾选周报均归属本人审批，防越权
  if (!auth.isAdmin) {
    for (const id of parsed.data.ids) {
      const target = getTimesheetById(id)
      if (target && target.approverUserId !== auth.userid) {
        return forbidden('所选周报中包含非您直属负责审批的记录')
      }
    }
  }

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
    pendingCount: auth.isAdmin
      ? countPendingApprovals()
      : countPendingApprovals(auth.userid),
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

// ==================== Excel (.xlsx) / CSV 一次性短链导出 ====================

const signDownloadSchema = z.object({
  type: z.enum(['workload', 'projects', 'timesheet']),
  format: z.enum(['xlsx', 'csv']).optional(),
  week: z.string().optional(),
  range: z.string().optional(),
  start: z.string().optional(),
  end: z.string().optional(),
})

const TS_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  submitted: '待审批',
  approved: '已通过',
  rejected: '已驳回',
}

const BUDGET_STATUS_LABEL: Record<string, string> = {
  none: '未设预算',
  normal: '正常',
  warning: '预警',
  exceeded: '已超支',
}

export async function handleSignDownload(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = signDownloadSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest('无效的导出参数')
  }

  const url = new URL(request.url)
  const queryFormat = url.searchParams.get('format')
  const format: 'xlsx' | 'csv' =
    parsed.data.format === 'csv' || queryFormat === 'csv' ? 'csv' : 'xlsx'

  const { type, week, range, start, end } = parsed.data

  if (format === 'xlsx') {
    let fromDate: string
    let toDate: string
    if (type === 'projects') {
      const resolved = resolveDateRange({ range, start, end })
      if (!resolved) return badRequest('无效的导出日期区间')
      fromDate = resolved.start
      toDate = resolved.end
    } else {
      const targetWeek =
        week && isValidYmd(week) ? getWeekStart(week) : getWeekStart(todayYmd())
      fromDate = targetWeek
      toDate = getWeekEnd(targetWeek)
    }

    const onlyUserId =
      type === 'timesheet' || !auth.isAdmin ? auth.userid : undefined

    const detailRows = listExportDetailRows(fromDate, toDate, onlyUserId)
    const projReport = getProjectReport(fromDate, toDate, onlyUserId)

    // 汇总各成员区间工时与费用
    const memberMap = new Map<
      number,
      {
        userName: string
        hours: number
        billableHours: number
        cost: number
        revenue: number
      }
    >()
    for (const d of detailRows) {
      const cur = memberMap.get(d.userid) ?? {
        userName: d.userName,
        hours: 0,
        billableHours: 0,
        cost: 0,
        revenue: 0,
      }
      cur.hours = Math.round((cur.hours + d.hours) * 100) / 100
      if (d.billable) {
        cur.billableHours = Math.round((cur.billableHours + d.hours) * 100) / 100
      }
      cur.cost = Math.round((cur.cost + d.estimatedCost) * 100) / 100
      cur.revenue = Math.round((cur.revenue + d.estimatedRevenue) * 100) / 100
      memberMap.set(d.userid, cur)
    }

    const summaryRows: Array<
      Array<string | number | boolean | null | undefined>
    > = [
      ...projReport.projects.map((p) => [
        '项目汇总',
        p.projectName,
        p.totalHours,
        p.manDays,
        p.billableHours,
        p.costRate > 0 ? p.estimatedCost : '',
        p.billableRate > 0 ? p.estimatedRevenue : '',
        p.budgetHours ?? '',
        p.burnPct !== null ? `${p.burnPct}%` : '',
        BUDGET_STATUS_LABEL[p.budgetStatus] || p.budgetStatus,
      ]),
      ...Array.from(memberMap.values())
        .sort((a, b) => b.hours - a.hours)
        .map((m) => [
          '成员汇总',
          m.userName,
          m.hours,
          Math.round((m.hours / 8) * 100) / 100,
          m.billableHours,
          m.cost > 0 ? m.cost : '',
          m.revenue > 0 ? m.revenue : '',
          '',
          '',
          '',
        ]),
    ]

    const xlsxBytes = await buildXlsxWorkbook([
      {
        name: '工时明细',
        headers: [
          '日期',
          '成员',
          '部门',
          '项目',
          '任务',
          '工时(h)',
          '可计费',
          '费率/成本',
          '备注',
          '周报状态',
        ],
        rows: detailRows.map((d) => {
          const rateCostText =
            d.costRate > 0
              ? `${d.costRate}元/h (¥${d.estimatedCost})`
              : d.billableRate > 0
                ? `计费${d.billableRate}元/h (¥${d.estimatedRevenue})`
                : '—'
          return [
            d.workDate,
            d.userName,
            d.departmentName || '—',
            d.projectName,
            d.taskName,
            d.hours,
            d.billable ? '是' : '否',
            rateCostText,
            d.note,
            TS_STATUS_LABEL[d.status] || d.status,
          ]
        }),
      },
      {
        name: '项目与成员汇总',
        headers: [
          '维度',
          '名称',
          '总工时(h)',
          '折合人天(8h/天)',
          '可计费工时(h)',
          '估算成本(元)',
          '估算产值(元)',
          '预算工时(h)',
          '预算执行率(%)',
          '状态',
        ],
        rows: summaryRows,
      },
    ])

    const filename = `timesheet-report-${fromDate}_${toDate}.xlsx`
    const token = createShortDownload({
      filename,
      contentType: XLSX_MIME,
      content: xlsxBytes,
    })

    return Response.json({
      downloadUrl: `/apps/timesheet/api/downloads/${token}`,
      filename,
      format: 'xlsx',
      expiresIn: 60,
    })
  }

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
      [
        '项目名称',
        '统计区间',
        '区间工时(h)',
        '折合人天(8h/天)',
        '可计费工时(h)',
        '不可计费工时(h)',
        '可计费占比(%)',
        '参与人数',
        '预算工时(h)',
        '预算人天',
        '累计已耗(h)',
        '预算消耗率(%)',
        '预算状态',
        '估算人力成本(元)',
        '估算计费产值(元)',
      ],
      report.projects.map((p) => [
        p.projectName,
        `${report.startDate} ~ ${report.endDate}`,
        p.totalHours,
        p.manDays,
        p.billableHours,
        p.nonBillableHours,
        p.billablePct,
        p.memberCount,
        p.budgetHours ?? '',
        p.budgetPersonDays ?? '',
        p.allTimeHours,
        p.burnPct ?? '',
        BUDGET_STATUS_LABEL[p.budgetStatus] || p.budgetStatus,
        p.costRate > 0 ? p.estimatedCost : '',
        p.billableRate > 0 ? p.estimatedRevenue : '',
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
    format: 'csv',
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

  const body =
    payload.content instanceof Uint8Array
      ? new Uint8Array(payload.content)
      : payload.content

  return new Response(body, {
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

// ==================== v0.2.0 智能任务推荐与批量导入 ====================

export async function handleSuggestedTasks(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const url = new URL(request.url)
  const weekParam = url.searchParams.get('week') || todayYmd()
  if (!isValidYmd(weekParam)) {
    return badRequest('无效的日期参数 week（格式需为 YYYY-MM-DD）')
  }

  const weekStart = getWeekStart(weekParam)
  const sheet = buildWeeklyTimesheetResponse(auth, weekStart)
  const { tasks, standalone } = await listDooTaskRecentTasks(tokenFrom(request))

  if (standalone) {
    return Response.json({
      weekStart,
      items: [],
      standalone: true,
      message: '当前处于独立运行模式，请在 DooTask 客户端内打开以自动拉取项目任务',
    })
  }

  const items = buildSuggestedTasks({
    rawTasks: tasks,
    currentUserId: auth.userid,
    weekStart,
    existingRows: sheet.rows,
  })

  return Response.json({
    weekStart,
    items,
    standalone: false,
    message:
      items.length === 0 ? '暂无可导入的 DooTask 进行中或近期任务' : undefined,
  })
}

const importTasksSchema = z.object({
  weekStart: z.string().refine(isValidYmd, '无效的周起始日期 weekStart'),
  items: z
    .array(
      z.object({
        projectId: z.coerce.number().int().min(0).default(0),
        projectName: z.string().trim().min(1).max(120),
        taskId: z.coerce.number().int().min(0).default(0),
        taskTitle: z.string().trim().min(1).max(200),
        billable: z.boolean().optional().default(true),
        defaultDay: z.string().optional(),
        defaultHours: z.coerce.number().min(0).max(24).optional().default(0),
      }),
    )
    .min(1, '请至少选择一个待导入任务')
    .max(100, '单次最多导入 100 条任务'),
})

export async function handleImportTasks(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = importTasksSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '导入参数无效')
  }

  try {
    const result = importTasksToWeek(auth, parsed.data)
    const token = tokenFrom(request)
    for (const pid of result.touchedProjectIds) {
      void checkAndNotifyProjectBudget(pid, token).catch(() => {})
    }
    const sheet = buildWeeklyTimesheetResponse(auth, parsed.data.weekStart)
    return Response.json({
      importedCount: result.importedCount,
      skippedCount: result.skippedCount,
      timesheet: sheet,
    })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '导入任务失败')
  }
}

// ==================== v0.2.0 项目预算与费率管理 ====================

export async function handleListBudgets(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  return Response.json({
    items: listProjectBudgets(),
    canManage: auth.isAdmin,
  })
}

const upsertBudgetSchema = z.object({
  projectName: z.string().trim().min(1, '请填写项目名称').max(120),
  budgetHours: z.coerce.number().positive('预算工时必须大于 0').max(100000),
  costRate: z.coerce.number().min(0).max(100000).optional().default(0),
  billableRate: z.coerce.number().min(0).max(100000).optional().default(0),
  alertThresholdPct: z.coerce
    .number()
    .int()
    .min(10, '预警阈值不能低于 10%')
    .max(100, '预警阈值不能超过 100%')
    .optional()
    .default(80),
  ownerUserId: z.coerce.number().int().min(0).nullable().optional().default(null),
})

export async function handleUpsertBudget(
  request: Request,
  projectId: string,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const cleanId = projectId.trim()
  if (!cleanId) return badRequest('无效的项目 ID')

  const body = await readJson(request)
  const parsed = upsertBudgetSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '预算参数无效')
  }

  try {
    const budget = upsertProjectBudget({
      projectId: cleanId,
      projectName: parsed.data.projectName,
      budgetHours: parsed.data.budgetHours,
      costRate: parsed.data.costRate,
      billableRate: parsed.data.billableRate,
      alertThresholdPct: parsed.data.alertThresholdPct,
      ownerUserId:
        parsed.data.ownerUserId && parsed.data.ownerUserId > 0
          ? parsed.data.ownerUserId
          : null,
      updatedBy: auth.userid,
    })
    return Response.json({ budget })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '保存项目预算失败')
  }
}

export async function handleDeleteBudget(
  request: Request,
  projectId: string,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const deleted = deleteProjectBudget(projectId)
  if (!deleted) {
    return notFound('该项目尚未配置预算')
  }
  return Response.json({ deleted: true })
}

// ==================== v0.3.0 工作日历（法定节假日与调休） ====================

export async function handleListCalendar(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth

  const url = new URL(request.url)
  const yearRaw = url.searchParams.get('year')
  const year = yearRaw ? Number.parseInt(yearRaw, 10) : undefined
  if (yearRaw && (!Number.isInteger(year) || (year ?? 0) < 2000 || (year ?? 0) > 2100)) {
    return badRequest('无效的年份参数 year')
  }

  return Response.json({
    year: year ?? new Date().getFullYear(),
    items: listCalendarOverrides(year),
    canManage: auth.isAdmin,
  })
}

const upsertCalendarSchema = z.object({
  date: z.string().refine(isValidYmd, '无效的日期（需为 YYYY-MM-DD）'),
  kind: z.enum(['holiday', 'workday']),
  name: z.string().trim().max(80).optional().default(''),
  hours: z.coerce.number().min(0).max(24).optional(),
})

export async function handleUpsertCalendar(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const body = await readJson(request)
  const parsed = upsertCalendarSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message || '日历参数无效')
  }

  try {
    const item = upsertCalendarOverride({
      ...parsed.data,
      createdBy: auth.userid,
    })
    return Response.json({ item })
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : '保存日历失败')
  }
}

export async function handleDeleteCalendar(
  request: Request,
  date: string,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  if (!isValidYmd(date)) {
    return badRequest('无效的日期参数')
  }
  const deleted = deleteCalendarOverride(date)
  if (!deleted) return notFound('该日期无日历覆盖项')
  return Response.json({ deleted: true })
}

export async function handlePresetCalendar(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth

  const result = importPreset2026Calendar(auth.userid)
  return Response.json({
    ...result,
    items: listCalendarOverrides(2026),
  })
}
