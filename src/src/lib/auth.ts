import { verifyUserToken } from '#/lib/dootask-server'
import { recordKnownAdminId } from '#/lib/repo/settings'
import type { AuthUser } from '#/lib/types'

export function getConfiguredAdminIds(): Array<number> {
  return (process.env.TIMESHEET_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0)
}

function isAdminUser(
  userid: number,
  identity: Array<string>,
  configuredAdmins: Array<number>,
): boolean {
  if (configuredAdmins.length > 0) {
    return configuredAdmins.includes(userid)
  }
  return identity.includes('admin')
}

/** 仅认 Authorization: Bearer <token>，不信任客户端自报的 x-user-id 等头。 */
export function tokenFrom(request: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

export function unauthorized(error = '未提供有效的身份令牌'): Response {
  return Response.json({ error, code: 'UNAUTHORIZED' }, { status: 401 })
}

export function forbidden(error = '仅管理员可执行此操作'): Response {
  return Response.json({ error, code: 'FORBIDDEN' }, { status: 403 })
}

export function badRequest(
  error: string,
  code = 'BAD_REQUEST',
  details?: unknown,
): Response {
  const body: Record<string, unknown> = { error, code }
  if (details !== undefined) body.details = details
  return Response.json(body, { status: 400 })
}

export function notFound(error = '资源不存在', code = 'NOT_FOUND'): Response {
  return Response.json({ error, code }, { status: 404 })
}

export async function requireUser(request: Request): Promise<AuthUser | Response> {
  const token = tokenFrom(request)
  const configuredAdmins = getConfiguredAdminIds()

  if (token) {
    const verified = await verifyUserToken(token)
    if (!verified) {
      return unauthorized('身份令牌无效或已过期')
    }
    const isAdmin = isAdminUser(
      verified.userid,
      verified.identity,
      configuredAdmins,
    )
    if (isAdmin) {
      recordKnownAdminId(verified.userid)
    }
    return {
      userid: verified.userid,
      nickname: verified.nickname,
      email: verified.email,
      avatar: verified.avatar,
      isAdmin,
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    const fallbackId = configuredAdmins[0] ?? 1
    recordKnownAdminId(fallbackId)
    return {
      userid: fallbackId,
      nickname: '演示管理员',
      email: 'demo@local',
      avatar: '',
      isAdmin: true,
    }
  }

  return unauthorized('未提供有效的身份令牌')
}

export async function requireAdmin(request: Request): Promise<AuthUser | Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  if (!auth.isAdmin) return forbidden()
  return auth
}

export async function readJson<T = Record<string, unknown>>(
  request: Request,
): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}
