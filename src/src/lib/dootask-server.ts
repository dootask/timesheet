import { resolveDepartmentApprover } from '#/lib/departments'
import {
  evaluateBudgetAlert,
  markBudgetAlertSent,
} from '#/lib/repo/budgets'
import {
  getBotConfig,
  getKnownAdminIds,
  setBotConfig,
} from '#/lib/repo/settings'
import {
  countPendingApprovals,
  listDistinctApproverIds,
} from '#/lib/repo/timesheet'
import type { RawDooTaskTask } from '#/lib/repo/timesheet'
import type {
  DepartmentLite,
  DooTaskProjectLite,
  DooTaskTaskLite,
  UserLite,
} from '#/lib/types'

const TOKEN_TTL_MS = 60_000
const DEFAULT_BOT_NAME = '工时助手'

function serverUrl(): string {
  return (process.env.DOOTASK_SERVER || 'http://nginx').replace(/\/+$/, '')
}

function appId(): string {
  return process.env.DOOTASK_APP_ID || 'timesheet'
}

export function normalizeAvatar(raw?: string): string | undefined {
  if (!raw) return undefined
  let s = raw.trim()
  if (!s) return undefined
  s = s.replace(/^\{\{RemoteURL\}\}\/?/, '/')
  const origin = serverUrl().replace(/\/+$/, '')
  if (origin && s.startsWith(origin)) s = s.slice(origin.length)
  s = s.replace(/^https?:\/\/(nginx|localhost|127\.0\.0\.1)(:\d+)?/i, '')
  return s || undefined
}

type DTClient = {
  get: <T = unknown>(api: string, params?: unknown) => Promise<T>
  post: <T = unknown>(api: string, body?: unknown) => Promise<T>
  sendBotMessage: <T = unknown>(message: {
    userid: number
    text: string
    bot_type?: string
    bot_name?: string
    silence?: boolean
  }) => Promise<T>
  setAppBadge: (
    userid: number,
    options: { count?: number; dot?: boolean; menuKey?: string },
  ) => Promise<unknown>
  getUserBasic: (userid: number) => Promise<{
    userid: number
    nickname?: string
    email?: string
    userimg?: string
  }>
  getUserInfo: (noCache?: boolean) => Promise<{
    userid: number
    identity?: Array<string>
    nickname?: string
    email?: string
    userimg?: string
  }>
}

async function makeClient(
  token: string,
  extra?: { appid?: string; secret?: string },
): Promise<DTClient | null> {
  try {
    const mod = await import('@dootask/tools')
    const Ctor = (
      mod as unknown as { DooTaskClient: new (o: unknown) => DTClient }
    ).DooTaskClient
    return new Ctor({
      token,
      server: serverUrl(),
      timeoutMs: 8000,
      ...(extra ?? {}),
    })
  } catch {
    return null
  }
}

export interface VerifiedUser {
  userid: number
  nickname: string
  email?: string
  avatar?: string
  identity: Array<string>
}

interface ServerState {
  tokenCache: Map<string, { value: VerifiedUser; expiresAt: number }>
  userCache: Map<number, UserLite>
  customTokenVerifier: ((token: string) => Promise<VerifiedUser | null>) | null
  customNotifySender:
    | ((userid: number, text: string, operatorToken: string | null) => Promise<boolean>)
    | null
}

const SERVER_STATE_KEY = Symbol.for('timesheet.server-state')

function serverState(): ServerState {
  const g = globalThis as unknown as Record<symbol, ServerState | undefined>
  return (g[SERVER_STATE_KEY] ??= {
    tokenCache: new Map(),
    userCache: new Map(),
    customTokenVerifier: null,
    customNotifySender: null,
  })
}

export function setTokenVerifierForTesting(
  fn: ((token: string) => Promise<VerifiedUser | null>) | null,
): void {
  const s = serverState()
  s.customTokenVerifier = fn
  s.tokenCache.clear()
}

export function setNotifySenderForTesting(
  fn:
    | ((userid: number, text: string, operatorToken: string | null) => Promise<boolean>)
    | null,
): void {
  serverState().customNotifySender = fn
}

export async function verifyUserToken(
  token: string | null,
): Promise<VerifiedUser | null> {
  if (!token) return null
  const s = serverState()
  if (s.customTokenVerifier) {
    return s.customTokenVerifier(token)
  }

  const now = Date.now()
  const hit = s.tokenCache.get(token)
  if (hit && hit.expiresAt > now) {
    return hit.value
  }

  try {
    const client = await makeClient(token)
    if (!client) return null
    const info = await client.getUserInfo(true)
    const userid = Number(info.userid)
    if (!Number.isFinite(userid) || userid <= 0) return null

    const value: VerifiedUser = {
      userid,
      nickname: info.nickname?.trim() || `用户#${userid}`,
      email: info.email || undefined,
      avatar: normalizeAvatar(info.userimg),
      identity: Array.isArray(info.identity) ? info.identity : [],
    }
    s.tokenCache.set(token, { value, expiresAt: now + TOKEN_TTL_MS })
    s.userCache.set(userid, {
      userid,
      nickname: value.nickname,
      email: value.email,
      avatar: value.avatar,
    })
    return value
  } catch {
    return null
  }
}

/** 列出当前用户可访问的 DooTask 项目列表（所有路径带 /api/ 前缀） */
export async function listDooTaskProjects(
  token: string | null,
): Promise<Array<DooTaskProjectLite>> {
  if (!token) {
    if (process.env.NODE_ENV !== 'production') {
      return [
        { id: 1001, name: 'DooTask 插件平台研发', desc: '本地演示项目' },
        { id: 1002, name: '客户成功与定制交付', desc: '本地演示项目' },
        { id: 1003, name: '内部效能与运维保障', desc: '本地演示项目' },
      ]
    }
    return []
  }

  try {
    const client = await makeClient(token)
    if (!client) return []

    const res = await client.get<{
      data?: Array<{ id?: number; name?: string; desc?: string; personal?: number }>
      list?: Array<{ id?: number; name?: string; desc?: string; personal?: number }>
    }>('/api/project/lists', {
      archived: 'no',
      getstatistics: 'no',
      pagesize: 100,
    })

    const rawList = Array.isArray(res?.data)
      ? res.data
      : Array.isArray(res?.list)
        ? res.list
        : Array.isArray(res)
          ? (res as Array<{ id?: number; name?: string; desc?: string; personal?: number }>)
          : []

    return rawList
      .filter((p) => Number(p.id) > 0 && p.name)
      .map((p) => ({
        id: Number(p.id),
        name: String(p.name),
        desc: p.desc ? String(p.desc) : undefined,
        personal: typeof p.personal === 'number' ? p.personal : undefined,
      }))
  } catch (e) {
    console.error('[timesheet] listDooTaskProjects failed:', (e as Error).message)
    return []
  }
}

/** 按项目列出 DooTask 任务（调用 /api/project/task/lists，独立模式优雅降级） */
export async function listDooTaskProjectTasks(
  token: string | null,
  projectId: number,
): Promise<Array<DooTaskTaskLite>> {
  if (!Number.isInteger(projectId) || projectId <= 0) return []

  if (!token) {
    if (process.env.NODE_ENV !== 'production') {
      const demoTasks: Record<number, Array<DooTaskTaskLite>> = {
        1001: [
          { id: 5001, projectId: 1001, name: '工时模块架构与接口设计' },
          { id: 5002, projectId: 1001, name: '核心前端交互与深浅色适配' },
          { id: 5003, projectId: 1001, name: '自动化测试与 CI 流水线' },
        ],
        1002: [
          { id: 5011, projectId: 1002, name: '重点客户部署方案评审' },
          { id: 5012, projectId: 1002, name: '企业客户工时报表定制' },
          { id: 5013, projectId: 1002, name: '数据迁移与历史工时校验' },
        ],
        1003: [
          { id: 5021, projectId: 1003, name: '监控告警与数据库巡检' },
          { id: 5022, projectId: 1003, name: '日常技术支持与答疑' },
        ],
      }
      return demoTasks[projectId] ?? []
    }
    return []
  }

  try {
    const client = await makeClient(token)
    if (!client) return []

    const res = await client.get<{
      data?: Array<{
        id?: number
        project_id?: number
        name?: string
        complete_at?: string | null
      }>
      list?: Array<{
        id?: number
        project_id?: number
        name?: string
        complete_at?: string | null
      }>
    }>('/api/project/task/lists', {
      project_id: projectId,
      archived: 'no',
      deleted: 'no',
      pagesize: 100,
    })

    const rawList = Array.isArray(res?.data)
      ? res.data
      : Array.isArray(res?.list)
        ? res.list
        : Array.isArray(res)
          ? (res as Array<{
              id?: number
              project_id?: number
              name?: string
              complete_at?: string | null
            }>)
          : []

    return rawList
      .filter((t) => Number(t.id) > 0 && t.name)
      .map((t) => ({
        id: Number(t.id),
        projectId: Number(t.project_id) || projectId,
        name: String(t.name),
        completeAt: t.complete_at ?? null,
      }))
  } catch (e) {
    console.error('[timesheet] listDooTaskProjectTasks failed:', (e as Error).message)
    return []
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchBotToken(
  client: DTClient,
  botUserId: number,
): Promise<string | null> {
  try {
    const dlg = await client.post<{ id?: number }>('/api/dialog/open/user', {
      userid: botUserId,
    })
    const dialogId = Number(dlg.id) || null
    if (!dialogId) return null

    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text: '/token',
    })

    for (let i = 0; i < 6; i++) {
      await delay(1500)
      const res = await client.get<{
        list?: Array<{
          type?: string
          msg?: { type?: string; data?: { token?: string } }
        }>
      }>('/api/dialog/msg/list', { dialog_id: dialogId, take: 10 })
      const list = Array.isArray(res.list) ? res.list : []
      for (const m of list) {
        if (
          m.type === 'template' &&
          m.msg?.type === '/token' &&
          m.msg.data?.token
        ) {
          return String(m.msg.data.token)
        }
      }
    }
    return null
  } catch (e) {
    console.error('[timesheet] fetchBotToken failed:', (e as Error).message)
    return null
  }
}

let ensureBotInFlight: Promise<{ userid: number | null; token: string } | null> | null =
  null

/**
 * 查找或创建「工时助手」机器人并持久化 bot_token 到 sys_settings。
 */
export async function ensureBot(
  operatorToken: string | null,
): Promise<{ userid: number | null; token: string } | null> {
  const cached = getBotConfig()
  if (cached.token) {
    return { userid: cached.userid, token: cached.token }
  }
  if (!operatorToken) return null

  if (ensureBotInFlight) return ensureBotInFlight

  ensureBotInFlight = (async () => {
    try {
      const client = await makeClient(operatorToken)
      if (!client) return null
      const name = cached.name || DEFAULT_BOT_NAME

      let botId: number | null = null
      try {
        const list = await client.get<{
          list?: Array<{ id?: number; name?: string }>
        }>('/api/users/bot/list')
        const found = (list.list ?? []).find((b) => b.name === name)
        if (found) botId = Number(found.id) || null
      } catch {
        // fallback to create
      }

      if (!botId) {
        const created = await client.post<{ id?: number }>(
          '/api/users/bot/edit',
          { name },
        )
        botId = Number(created.id) || null
      }
      if (!botId) return null

      const token = await fetchBotToken(client, botId)
      if (!token) return null

      setBotConfig({ userid: botId, token, name })
      return { userid: botId, token }
    } catch (e) {
      console.error('[timesheet] ensureBot failed:', (e as Error).message)
      return null
    } finally {
      ensureBotInFlight = null
    }
  })()

  return ensureBotInFlight
}

export async function notifyUser(
  userid: number,
  text: string,
  operatorToken: string | null = null,
): Promise<boolean> {
  if (!userid || userid <= 0 || !text) return false
  const s = serverState()
  if (s.customNotifySender) {
    return s.customNotifySender(userid, text, operatorToken)
  }

  try {
    const bot = await ensureBot(operatorToken)
    if (bot?.token) {
      const client = await makeClient(bot.token)
      if (client) {
        const dlg = await client.post<{ id?: number }>(
          '/api/dialog/open/user',
          { userid },
        )
        const dialogId = Number(dlg.id) || null
        if (dialogId) {
          await client.post('/api/dialog/msg/sendtext', {
            dialog_id: dialogId,
            text,
            text_type: 'md',
          })
          return true
        }
      }
    }

    if (operatorToken) {
      const client = await makeClient(operatorToken)
      if (client) {
        await client.sendBotMessage({
          userid,
          text,
          bot_name: DEFAULT_BOT_NAME,
        })
        return true
      }
    }

    return false
  } catch (e) {
    console.error('[timesheet] notifyUser failed:', (e as Error).message)
    return false
  }
}

/** 构造 DooTask 聊天卡片内的 open-micro-app 按钮（复用主入口 data-app-key="home"） */
export function buildOpenAppCard(
  query: Record<string, string>,
  label: string,
): string {
  const id = appId()
  const encoded = JSON.stringify(query)
  return `> <div class="open-micro-app" data-app-id="${id}" data-app-key="home" data-app-query='${encoded}'>${label}</div>`
}

/** 获取所有需要接收审批通知和角标同步的管理员 ID */
export function resolveAdminUserIds(): Array<number> {
  const configured = (process.env.TIMESHEET_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0)
  if (configured.length > 0) return configured
  return getKnownAdminIds()
}

/** 获取当前用户所属部门列表（带 /api/ 前缀） */
export async function listUserDepartments(
  token: string | null,
): Promise<Array<DepartmentLite>> {
  if (!token) return []
  try {
    const client = await makeClient(token)
    if (!client) return []
    const res = await client.get<
      | Array<{ id?: number; name?: string; parent_id?: number; owner_userid?: number }>
      | { data?: Array<{ id?: number; name?: string; parent_id?: number; owner_userid?: number }> }
    >('/api/users/info/departments')
    const raw = Array.isArray(res)
      ? res
      : Array.isArray(res?.data)
        ? res.data
        : []
    return raw
      .filter((d) => Number(d.id) > 0)
      .map((d) => ({
        id: Number(d.id),
        name: String(d.name || '').trim(),
        parentId: Number(d.parent_id) || 0,
        ownerUserId: Number(d.owner_userid) || 0,
      }))
  } catch (e) {
    console.error('[timesheet] listUserDepartments failed:', (e as Error).message)
    return []
  }
}

/** 获取通讯录部门树（带 /api/ 前缀，扁平化兼容 children 结构） */
export async function listContactsDepartments(
  token: string | null,
): Promise<Array<DepartmentLite>> {
  if (!token) return []
  try {
    const client = await makeClient(token)
    if (!client) return []
    type RawDept = {
      id?: number
      name?: string
      parent_id?: number
      owner_userid?: number
      children?: Array<RawDept>
    }
    const res = await client.get<{
      departments?: Array<RawDept>
      data?: { departments?: Array<RawDept> } | Array<RawDept>
    }>('/api/contacts/departments')

    const roots: Array<RawDept> = Array.isArray(res?.departments)
      ? res.departments
      : Array.isArray((res?.data as { departments?: Array<RawDept> } | undefined)?.departments)
        ? (res.data as { departments: Array<RawDept> }).departments
        : Array.isArray(res?.data)
          ? (res.data as Array<RawDept>)
          : []

    const flat: Array<DepartmentLite> = []
    const walk = (nodes: Array<RawDept>) => {
      for (const n of nodes) {
        if (Number(n.id) > 0) {
          flat.push({
            id: Number(n.id),
            name: String(n.name || '').trim(),
            parentId: Number(n.parent_id) || 0,
            ownerUserId: Number(n.owner_userid) || 0,
          })
        }
        if (Array.isArray(n.children) && n.children.length > 0) {
          walk(n.children)
        }
      }
    }
    walk(roots)
    return flat
  } catch (e) {
    console.error('[timesheet] listContactsDepartments failed:', (e as Error).message)
    return []
  }
}

/** 解析提交人的直属部门审批人（部门负责人本人提交时向上查找上级部门负责人） */
export async function resolveSubmitterApprover(
  token: string | null,
  submitterUserId: number,
): Promise<{ approverUserId: number | null; departmentName: string }> {
  if (!token) return { approverUserId: null, departmentName: '' }
  const userDepts = await listUserDepartments(token)
  if (userDepts.length === 0) {
    return { approverUserId: null, departmentName: '' }
  }

  // 先尝试仅用直属部门解析（普通成员一步命中，省一次 RPC）
  const direct = resolveDepartmentApprover({
    submitterUserId,
    userDepartments: userDepts,
    allDepartments: userDepts,
  })
  if (direct.approverUserId) {
    return direct
  }

  // 提交人是部门负责人或直属部门未设负责人：拉取完整部门树向上查找上级负责人
  const allDepts = await listContactsDepartments(token)
  return resolveDepartmentApprover({
    submitterUserId,
    userDepartments: userDepts,
    allDepartments: allDepts,
  })
}

/** 同步所有管理员与部门审批人的菜单角标（badge_clear_on_open: false，按各自待办数下推） */
export async function syncAdminBadges(
  extraApproverIds: Array<number> = [],
): Promise<void> {
  const secret = process.env.APP_SECRET?.trim()
  if (!secret) return

  const adminIds = resolveAdminUserIds()
  const adminSet = new Set(adminIds)
  const deptApprovers = new Set<number>([
    ...listDistinctApproverIds(),
    ...extraApproverIds.filter((id) => Number.isInteger(id) && id > 0),
  ])
  for (const aid of adminSet) {
    deptApprovers.delete(aid)
  }

  if (adminIds.length === 0 && deptApprovers.size === 0) return

  const totalPending = countPendingApprovals()
  try {
    const client = await makeClient('', { appid: appId(), secret })
    if (!client) return

    const tasks: Array<Promise<unknown>> = []
    for (const uid of adminIds) {
      tasks.push(
        client
          .setAppBadge(
            uid,
            totalPending > 0
              ? { count: totalPending, menuKey: 'home' }
              : { count: 0, dot: false, menuKey: 'home' },
          )
          .catch(() => {}),
      )
    }
    for (const uid of deptApprovers) {
      const ownPending = countPendingApprovals(uid)
      tasks.push(
        client
          .setAppBadge(
            uid,
            ownPending > 0
              ? { count: ownPending, menuKey: 'home' }
              : { count: 0, dot: false, menuKey: 'home' },
          )
          .catch(() => {}),
      )
    }
    await Promise.all(tasks)
  } catch (e) {
    console.error('[timesheet] syncAdminBadges failed:', (e as Error).message)
  }
}

/** 周报提交后通知审批人（优先通知直属部门负责人，无直属负责人时回退全局管理员） */
export async function notifyAdminsOnSubmit(params: {
  submitterId: number
  submitterName: string
  weekStart: string
  totalHours: number
  approverUserId?: number | null
  departmentName?: string
  operatorToken: string | null
}): Promise<void> {
  const recipients = new Set<number>()
  if (
    params.approverUserId &&
    params.approverUserId > 0 &&
    params.approverUserId !== params.submitterId
  ) {
    recipients.add(params.approverUserId)
  } else {
    for (const id of resolveAdminUserIds()) {
      if (id !== params.submitterId) recipients.add(id)
    }
  }

  const lines = [
    `**【工时审批】${params.submitterName} 提交了周工时**`,
    `- **所属周次**：${params.weekStart} 所在周`,
    `- **填报工时**：${params.totalHours} 小时`,
  ]
  if (params.departmentName) {
    lines.push(`- **所属部门**：${params.departmentName}`)
  }
  lines.push(
    '',
    buildOpenAppCard(
      { tab: 'approvals', week: params.weekStart },
      '前往审批周报',
    ),
  )
  const text = lines.join('\n')

  for (const uid of Array.from(recipients).slice(0, 20)) {
    await notifyUser(uid, text, params.operatorToken).catch(() => {})
  }
  await syncAdminBadges(
    params.approverUserId ? [params.approverUserId] : [],
  )
}

/** 拉取当前用户在 DooTask 中的近期任务（用于一键智能预填周工时） */
export async function listDooTaskRecentTasks(
  token: string | null,
): Promise<{ tasks: Array<RawDooTaskTask>; standalone: boolean }> {
  if (!token) {
    return { tasks: [], standalone: true }
  }

  try {
    const client = await makeClient(token)
    if (!client) return { tasks: [], standalone: false }

    type RawApiTask = {
      id?: number
      name?: string
      project_id?: number
      project_name?: string
      project?: { id?: number; name?: string } | null
      complete_at?: string | null
      updated_at?: string | null
      start_at?: string | null
      end_at?: string | null
      task_user?: Array<{ userid?: number; owner?: number }>
    }

    const res = await client.get<{
      data?: Array<RawApiTask>
      list?: Array<RawApiTask>
    }>('/api/project/task/lists', {
      with_extend: 'project_name',
      archived: 'no',
      deleted: 'no',
      pagesize: 60,
    })

    const rawList = Array.isArray(res?.data)
      ? res.data
      : Array.isArray(res?.list)
        ? res.list
        : Array.isArray(res)
          ? (res as Array<RawApiTask>)
          : []

    const tasks: Array<RawDooTaskTask> = rawList
      .filter((t) => Number(t.id) > 0 && t.name)
      .map((t) => ({
        id: Number(t.id),
        name: String(t.name),
        projectId: Number(t.project_id) || 0,
        projectName:
          (t.project_name && String(t.project_name).trim()) ||
          (t.project?.name && String(t.project.name).trim()) ||
          `项目#${Number(t.project_id) || 0}`,
        completeAt: t.complete_at ? String(t.complete_at) : null,
        updatedAt: t.updated_at ? String(t.updated_at) : null,
        startAt: t.start_at ? String(t.start_at) : null,
        endAt: t.end_at ? String(t.end_at) : null,
        userIds: Array.isArray(t.task_user)
          ? t.task_user
              .map((u) => Number(u.userid))
              .filter((id) => Number.isInteger(id) && id > 0)
          : [],
      }))

    return { tasks, standalone: false }
  } catch (e) {
    console.error('[timesheet] listDooTaskRecentTasks failed:', (e as Error).message)
    return { tasks: [], standalone: false }
  }
}

/**
 * 检查指定项目是否首次触发预算预警/超支红线，若触发则去重发送机器人告警给负责人及管理员。
 */
export async function checkAndNotifyProjectBudget(
  projectId: string | number,
  operatorToken: string | null = null,
): Promise<{ triggered: boolean; level?: 'warning' | 'exceeded'; sentCount: number }> {
  const numericId = Number(projectId)
  if (!projectId || (Number.isFinite(numericId) && numericId <= 0)) {
    return { triggered: false, sentCount: 0 }
  }

  const alert = evaluateBudgetAlert(projectId)
  if (!alert) {
    return { triggered: false, sentCount: 0 }
  }

  const { level, budget, allTimeHours, burnPct } = alert
  // 先落库标记避免并发重复发通知
  markBudgetAlertSent(budget.projectId, level)

  const recipients = new Set<number>(resolveAdminUserIds())
  if (budget.ownerUserId && budget.ownerUserId > 0) {
    recipients.add(budget.ownerUserId)
  }

  const title =
    level === 'exceeded'
      ? `**【项目预算超支】${budget.projectName} 工时已超预算**`
      : `**【项目预算预警】${budget.projectName} 工时消耗已达 ${burnPct}%**`

  const budgetDays = Math.round((budget.budgetHours / 8) * 100) / 100
  const usedDays = Math.round((allTimeHours / 8) * 100) / 100
  const text = [
    title,
    `- **项目预算**：${budget.budgetHours} 小时（${budgetDays} 人天）`,
    `- **累计已耗**：${allTimeHours} 小时（${usedDays} 人天，消耗率 ${burnPct}%）`,
    `- **预警阈值**：${budget.alertThresholdPct}%`,
    '',
    buildOpenAppCard({ tab: 'projects' }, '查看项目预算报表'),
  ].join('\n')

  let sentCount = 0
  for (const uid of Array.from(recipients).slice(0, 20)) {
    const ok = await notifyUser(uid, text, operatorToken).catch(() => false)
    if (ok) sentCount += 1
  }

  return { triggered: true, level, sentCount }
}

/** 周报审批结果通知填报人 */
export async function notifyOwnerOnReview(params: {
  ownerId: number
  reviewerName: string
  weekStart: string
  action: 'approve' | 'reject' | 'unlock'
  reason?: string
  operatorToken: string | null
}): Promise<void> {
  const titleMap = {
    approve: `**【工时通知】您的周工时已审批通过**`,
    reject: `**【工时通知】您的周工时已被驳回**`,
    unlock: `**【工时通知】您的周工时已解锁退回草稿**`,
  }
  const lines = [
    titleMap[params.action],
    `- **所属周次**：${params.weekStart} 所在周`,
    `- **操作人**：${params.reviewerName}`,
  ]
  if (params.action === 'reject' && params.reason) {
    lines.push(`- **驳回原因**：${params.reason}`)
  }
  lines.push(
    '',
    buildOpenAppCard(
      { tab: 'timesheet', week: params.weekStart },
      '查看本周工时',
    ),
  )

  await notifyUser(params.ownerId, lines.join('\n'), params.operatorToken).catch(
    () => {},
  )
  await syncAdminBadges()
}
