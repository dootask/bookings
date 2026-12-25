import { verifyUserToken } from '#/lib/dootask-server'
import type { AuthUser, Booking, EventType } from '#/lib/types'

export function getConfiguredAdminIds(): Array<number> {
  return (process.env.BOOKINGS_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0)
}

export function resolveIsAdmin(
  userid: number,
  identity: Array<string>,
  configuredAdmins: Array<number>,
): boolean {
  const isSysAdmin = identity.includes('admin')
  if (configuredAdmins.length > 0) {
    return configuredAdmins.includes(userid) || isSysAdmin
  }
  return isSysAdmin
}

export function canManageEventType(
  user: AuthUser,
  eventType: Pick<EventType, 'ownerId' | 'createdBy' | 'hostUsers'>,
): boolean {
  if (user.isAdmin) return true
  if (eventType.ownerId === user.userid || eventType.createdBy === user.userid) {
    return true
  }
  return eventType.hostUsers.some((h) => h.userid === user.userid)
}

export function canAccessBooking(
  user: AuthUser,
  booking: Pick<Booking, 'hostUserId'>,
): boolean {
  if (user.isAdmin) return true
  return booking.hostUserId === user.userid
}

/** 仅认 Authorization: Bearer <token>，不信任前端自报头 */
export function tokenFrom(request: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

export function unauthorized(error = '未提供有效的身份令牌'): Response {
  return Response.json({ error, code: 'UNAUTHORIZED' }, { status: 401 })
}

export function forbidden(error = '无权执行此操作'): Response {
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

export function conflict(error: string, code = 'SLOT_CONFLICT'): Response {
  return Response.json({ error, code }, { status: 409 })
}

/**
 * 所有内部 /api/* 接口强制校验 DooTask Bearer Token：
 * 无 Token 或 Token 校验失败一律返回 HTTP 401。
 */
export async function requireUser(
  request: Request,
): Promise<AuthUser | Response> {
  const token = tokenFrom(request)
  if (!token) {
    return unauthorized('未提供有效的身份令牌')
  }

  const verified = await verifyUserToken(token)
  if (!verified) {
    return unauthorized('身份令牌无效或已过期')
  }

  const configured = getConfiguredAdminIds()
  const isAdmin = resolveIsAdmin(
    verified.userid,
    verified.identity,
    configured,
  )

  return {
    userid: verified.userid,
    nickname: verified.nickname,
    email: verified.email,
    avatar: verified.avatar,
    isAdmin,
  }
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
