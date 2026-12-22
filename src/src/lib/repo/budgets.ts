import { getDb } from '#/lib/db'
import type {
  BudgetStatus,
  ProjectBudget,
  ProjectBudgetOverview,
} from '#/lib/types'

interface DbBudgetRow {
  project_id: string
  project_name: string
  budget_hours: number
  cost_rate: number
  billable_rate: number
  alert_threshold_pct: number
  owner_user_id: number | null
  alert_warn_sent_at: string | null
  alert_exceed_sent_at: string | null
  updated_by: number | null
  updated_at: string
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function mapBudget(r: DbBudgetRow): ProjectBudget {
  const budgetHours = round2(Number(r.budget_hours) || 0)
  return {
    projectId: String(r.project_id),
    projectName: r.project_name,
    budgetHours,
    budgetPersonDays: round2(budgetHours / 8),
    costRate: round2(Number(r.cost_rate) || 0),
    billableRate: round2(Number(r.billable_rate) || 0),
    alertThresholdPct: Number(r.alert_threshold_pct) || 80,
    ownerUserId: r.owner_user_id !== null ? Number(r.owner_user_id) : null,
    alertWarnSentAt: r.alert_warn_sent_at,
    alertExceedSentAt: r.alert_exceed_sent_at,
    updatedBy: r.updated_by !== null ? Number(r.updated_by) : null,
    updatedAt: r.updated_at,
  }
}

export function classifyBudgetStatus(
  burnPct: number | null,
  alertThresholdPct: number | null,
): BudgetStatus {
  if (burnPct === null || alertThresholdPct === null) return 'none'
  if (burnPct >= 100) return 'exceeded'
  if (burnPct >= alertThresholdPct) return 'warning'
  return 'normal'
}

export function getProjectAllTimeHoursMap(): Map<string, number> {
  const db = getDb()
  const rows = db
    .prepare(`
      SELECT CAST(project_id AS TEXT) AS pid, COALESCE(SUM(hours), 0) AS total
      FROM time_entries
      WHERE hours > 0
      GROUP BY project_id
    `)
    .all() as Array<{ pid: string; total: number }>

  const map = new Map<string, number>()
  for (const r of rows) {
    map.set(String(r.pid), round2(Number(r.total) || 0))
  }
  return map
}

export function getProjectAllTimeHours(projectId: string | number): number {
  const db = getDb()
  const numericId = Number(projectId)
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(hours), 0) AS total FROM time_entries WHERE project_id = ? AND hours > 0',
    )
    .get(Number.isFinite(numericId) ? numericId : projectId) as { total: number }
  return round2(Number(row?.total || 0))
}

export function getProjectBudget(
  projectId: string | number,
): ProjectBudget | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM project_budgets WHERE project_id = ?')
    .get(String(projectId)) as DbBudgetRow | undefined
  return row ? mapBudget(row) : null
}

export function listProjectBudgets(): Array<ProjectBudgetOverview> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM project_budgets ORDER BY updated_at DESC, project_name ASC')
    .all() as Array<DbBudgetRow>
  const allTimeMap = getProjectAllTimeHoursMap()

  return rows.map((r) => {
    const b = mapBudget(r)
    const allTimeHours = allTimeMap.get(b.projectId) ?? 0
    const burnPct =
      b.budgetHours > 0 ? round1((allTimeHours / b.budgetHours) * 100) : 0
    const remainingHours = round2(b.budgetHours - allTimeHours)
    const budgetStatus = classifyBudgetStatus(burnPct, b.alertThresholdPct)
    return {
      ...b,
      allTimeHours,
      burnPct,
      remainingHours,
      budgetStatus,
      estimatedCost: round2(allTimeHours * b.costRate),
      estimatedRevenue: round2(allTimeHours * b.billableRate),
    }
  })
}

export function upsertProjectBudget(input: {
  projectId: string | number
  projectName: string
  budgetHours: number
  costRate?: number
  billableRate?: number
  alertThresholdPct?: number
  ownerUserId?: number | null
  updatedBy?: number | null
}): ProjectBudgetOverview {
  const db = getDb()
  const projectId = String(input.projectId).trim()
  if (!projectId) throw new Error('无效的项目 ID')
  const projectName = input.projectName.trim() || `项目#${projectId}`
  const budgetHours = round2(Number(input.budgetHours))
  if (!Number.isFinite(budgetHours) || budgetHours <= 0) {
    throw new Error('预算工时必须大于 0')
  }
  const alertThresholdPct = Math.round(Number(input.alertThresholdPct ?? 80))
  if (
    !Number.isInteger(alertThresholdPct) ||
    alertThresholdPct < 10 ||
    alertThresholdPct > 100
  ) {
    throw new Error('预警阈值需在 10% ~ 100% 之间')
  }
  const costRate = Math.max(0, round2(Number(input.costRate ?? 0) || 0))
  const billableRate = Math.max(0, round2(Number(input.billableRate ?? 0) || 0))
  const ownerUserId =
    input.ownerUserId && Number.isInteger(Number(input.ownerUserId)) && Number(input.ownerUserId) > 0
      ? Number(input.ownerUserId)
      : null

  const existing = getProjectBudget(projectId)
  const allTimeHours = getProjectAllTimeHours(projectId)
  const newBurnPct = budgetHours > 0 ? round1((allTimeHours / budgetHours) * 100) : 0

  // 调高预算（或阈值）后若消耗率回落到对应红线以下，自动重置告警标记以便未来再次触发
  let nextWarnSent = existing?.alertWarnSentAt ?? null
  let nextExceedSent = existing?.alertExceedSentAt ?? null
  if (newBurnPct < alertThresholdPct) {
    nextWarnSent = null
    nextExceedSent = null
  } else if (newBurnPct < 100) {
    nextExceedSent = null
  }

  const nowIso = new Date().toISOString()
  db.prepare(`
    INSERT INTO project_budgets (
      project_id, project_name, budget_hours, cost_rate, billable_rate,
      alert_threshold_pct, owner_user_id, alert_warn_sent_at, alert_exceed_sent_at,
      updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      project_name = excluded.project_name,
      budget_hours = excluded.budget_hours,
      cost_rate = excluded.cost_rate,
      billable_rate = excluded.billable_rate,
      alert_threshold_pct = excluded.alert_threshold_pct,
      owner_user_id = excluded.owner_user_id,
      alert_warn_sent_at = excluded.alert_warn_sent_at,
      alert_exceed_sent_at = excluded.alert_exceed_sent_at,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(
    projectId,
    projectName,
    budgetHours,
    costRate,
    billableRate,
    alertThresholdPct,
    ownerUserId,
    nextWarnSent,
    nextExceedSent,
    input.updatedBy ?? null,
    nowIso,
  )

  const saved = getProjectBudget(projectId)!
  const remainingHours = round2(saved.budgetHours - allTimeHours)
  return {
    ...saved,
    allTimeHours,
    burnPct: newBurnPct,
    remainingHours,
    budgetStatus: classifyBudgetStatus(newBurnPct, saved.alertThresholdPct),
    estimatedCost: round2(allTimeHours * saved.costRate),
    estimatedRevenue: round2(allTimeHours * saved.billableRate),
  }
}

export function deleteProjectBudget(projectId: string | number): boolean {
  const db = getDb()
  const res = db
    .prepare('DELETE FROM project_budgets WHERE project_id = ?')
    .run(String(projectId))
  return res.changes > 0
}

export function markBudgetAlertSent(
  projectId: string | number,
  level: 'warning' | 'exceeded',
  sentAtIso: string = new Date().toISOString(),
): void {
  const db = getDb()
  if (level === 'exceeded') {
    db.prepare(
      'UPDATE project_budgets SET alert_exceed_sent_at = ?, alert_warn_sent_at = COALESCE(alert_warn_sent_at, ?) WHERE project_id = ?',
    ).run(sentAtIso, sentAtIso, String(projectId))
  } else {
    db.prepare(
      'UPDATE project_budgets SET alert_warn_sent_at = ? WHERE project_id = ?',
    ).run(sentAtIso, String(projectId))
  }
}

/** 评估项目预算是否首次触达预警/超支红线，返回需发送的告警信息（幂等去重） */
export function evaluateBudgetAlert(projectId: string | number): {
  level: 'warning' | 'exceeded'
  budget: ProjectBudget
  allTimeHours: number
  burnPct: number
} | null {
  const budget = getProjectBudget(projectId)
  if (!budget || budget.budgetHours <= 0) return null

  const allTimeHours = getProjectAllTimeHours(projectId)
  const burnPct = round1((allTimeHours / budget.budgetHours) * 100)

  if (burnPct >= 100 && !budget.alertExceedSentAt) {
    return { level: 'exceeded', budget, allTimeHours, burnPct }
  }
  if (burnPct >= budget.alertThresholdPct && !budget.alertWarnSentAt) {
    return { level: 'warning', budget, allTimeHours, burnPct }
  }
  return null
}
