import {
  claimDuePreMeetingReminders,
  countTodayPendingForUser,
  getBotConfig,
  setBotConfig,
} from '#/lib/repo/bookings'
import { formatBookingTimeRange } from '#/lib/slots'
import type { Booking } from '#/lib/types'

const TOKEN_TTL_MS = 60_000
const DEFAULT_BOT_NAME = '预约排期助手'

function serverUrl(): string {
  return (process.env.DOOTASK_SERVER || 'http://nginx').replace(/\/+$/, '')
}

function appId(): string {
  return process.env.DOOTASK_APP_ID || 'bookings'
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
  customTokenVerifier: ((token: string) => Promise<VerifiedUser | null>) | null
  customNotifySender:
    | ((
        userid: number,
        text: string,
        operatorToken: string | null,
      ) => Promise<boolean>)
    | null
  customBadgeSetter:
    | ((userid: number, count: number, menuKey: string) => Promise<void>)
    | null
}

const SERVER_STATE_KEY = Symbol.for('bookings.server-state')

function serverState(): ServerState {
  const g = globalThis as unknown as Record<symbol, ServerState | undefined>
  return (g[SERVER_STATE_KEY] ??= {
    tokenCache: new Map(),
    customTokenVerifier: null,
    customNotifySender: null,
    customBadgeSetter: null,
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
    | ((
        userid: number,
        text: string,
        operatorToken: string | null,
      ) => Promise<boolean>)
    | null,
): void {
  serverState().customNotifySender = fn
}

export function setBadgeSetterForTesting(
  fn:
    | ((userid: number, count: number, menuKey: string) => Promise<void>)
    | null,
): void {
  serverState().customBadgeSetter = fn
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
    return value
  } catch {
    return null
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
    console.error('[bookings] fetchBotToken failed:', (e as Error).message)
    return null
  }
}

let ensureBotInFlight: Promise<{
  userid: number | null
  token: string
} | null> | null = null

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
      console.error('[bookings] ensureBot failed:', (e as Error).message)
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
    console.error('[bookings] notifyUser failed:', (e as Error).message)
    return false
  }
}

/** 构造 DooTask 聊天卡片内的 open-micro-app 按钮（纯文本无 emoji，data-app-key="home"） */
export function buildOpenAppCard(
  query: Record<string, string>,
  label: string,
): string {
  const id = appId()
  const encoded = JSON.stringify(query)
  return `> <div class="open-micro-app" data-app-id="${id}" data-app-key="home" data-app-query='${encoded}'>${label}</div>`
}

export type BookingNotifyKind = 'created' | 'rescheduled' | 'cancelled' | 'reminder'

/** 构造预约通知 Markdown 卡片（无 emoji，防缺字方框） */
export function buildBookingBotMarkdown(
  booking: Booking,
  kind: BookingNotifyKind,
): string {
  const prefixMap: Record<BookingNotifyKind, string> = {
    created: '【新预约通知】',
    rescheduled: '【预约改期通知】',
    cancelled: '【预约取消通知】',
    reminder: '【会前 15 分钟提醒】',
  }
  const timeRange = formatBookingTimeRange(
    booking.startTime,
    booking.endTime,
    booking.timezone,
  )
  const meetingLabel =
    booking.meetingType === 'online'
      ? '线上会议'
      : booking.meetingType === 'phone'
        ? '电话沟通'
        : '线下面谈'

  const lines = [
    `**${prefixMap[kind]}${booking.eventTitle}**`,
    `- **预约编号**：${booking.bookingCode}`,
    `- **预约时间**：${timeRange.full} (${booking.timezone})`,
    `- **预约访客**：${booking.guestName}（${booking.guestContact}）`,
    `- **会议方式**：${meetingLabel}${booking.meetingLocation ? ` · ${booking.meetingLocation}` : ''}`,
  ]

  if (kind === 'cancelled' && booking.cancelReason) {
    lines.push(`- **取消原因**：${booking.cancelReason}`)
  } else if (booking.guestNotes) {
    lines.push(`- **访客备注**：${booking.guestNotes.slice(0, 120)}`)
  }

  lines.push(
    '',
    buildOpenAppCard({ bookingId: booking.id }, '查看预约详情'),
  )
  return lines.join('\n')
}

export async function syncHostBadge(userId: number): Promise<number> {
  const count = countTodayPendingForUser(userId)
  const s = serverState()
  if (s.customBadgeSetter) {
    await s.customBadgeSetter(userId, count, 'home')
    return count
  }
  const secret = process.env.APP_SECRET?.trim()
  if (!secret) return count
  try {
    const client = await makeClient('', { appid: appId(), secret })
    if (!client) return count
    await client.setAppBadge(
      userId,
      count > 0
        ? { count, menuKey: 'home' }
        : { count: 0, dot: false, menuKey: 'home' },
    )
  } catch (e) {
    console.error('[bookings] syncHostBadge failed:', (e as Error).message)
  }
  return count
}

export async function dispatchBookingNotification(params: {
  booking: Booking
  kind: BookingNotifyKind
  operatorToken?: string | null
}): Promise<boolean> {
  const text = buildBookingBotMarkdown(params.booking, params.kind)
  const ok = await notifyUser(
    params.booking.hostUserId,
    text,
    params.operatorToken ?? null,
  ).catch(() => false)
  void syncHostBadge(params.booking.hostUserId)
  return ok
}

/** 每分钟由 Nitro 定时任务调用，扫描触发会前 15 分钟机器人提醒 */
export async function runReminderScan(options?: {
  now?: Date
  operatorToken?: string | null
}): Promise<{ scanned: number; notified: number }> {
  const due = claimDuePreMeetingReminders(options?.now)
  let notified = 0
  for (const booking of due) {
    const ok = await dispatchBookingNotification({
      booking,
      kind: 'reminder',
      operatorToken: options?.operatorToken ?? null,
    })
    if (ok) notified += 1
  }
  return { scanned: due.length, notified }
}
