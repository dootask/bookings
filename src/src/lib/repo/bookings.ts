import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import {
  DEFAULT_TIMEZONE,
  addDaysIsoDate,
  computeUserDaySlots,
  defaultWeeklyHours,
  getZonedParts,
  isValidTimezone,
  normalizeSlug,
  pickRoundRobinHost,
} from '#/lib/slots'
import type {
  AssignmentMode,
  AuthUser,
  AvailabilityException,
  AvailabilitySchedule,
  Booking,
  BookingStatus,
  BookingTabCounts,
  BookingsKpi,
  CustomQuestion,
  EventType,
  MeetingType,
  PublicBookingDetail,
  PublicEventType,
  TimeRange,
  TimeSlot,
  UserLite,
  WeeklyHours,
} from '#/lib/types'

export class SlotConflictError extends Error {
  readonly code = 'SLOT_CONFLICT'
  constructor(message = '该时间槽已被抢先预约，请刷新后选择其他时段') {
    super(message)
    this.name = 'SlotConflictError'
  }
}

export class BookingValidationError extends Error {
  readonly code: string
  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(message)
    this.name = 'BookingValidationError'
    this.code = code
  }
}

interface EventTypeRow {
  id: string
  slug: string
  title: string
  description: string
  duration_minutes: number
  buffer_before_minutes: number
  buffer_after_minutes: number
  daily_limit: number
  min_notice_hours: number
  max_advance_days: number
  meeting_type: string
  meeting_location: string
  assignment_mode: string
  owner_id: number
  owner_name: string
  owner_avatar: string
  host_users_json: string
  custom_questions_json: string
  color: string
  is_active: number
  timezone: string
  created_by: number
  created_at: string
  updated_at: string
}

interface BookingRow {
  id: string
  booking_code: string
  manage_token: string
  event_type_id: string
  event_title: string
  event_slug: string
  duration_minutes: number
  buffer_before_minutes: number
  buffer_after_minutes: number
  meeting_type: string
  meeting_location: string
  host_user_id: number
  host_user_name: string
  host_user_avatar: string
  guest_name: string
  guest_contact: string
  guest_email: string
  guest_phone: string
  guest_notes: string
  answers_json: string
  host_notes: string
  start_time: string
  end_time: string
  timezone: string
  status: string
  cancel_reason: string
  cancelled_by: string
  reminder_sent_at: string | null
  created_at: string
  updated_at: string
}

interface AvailabilityRow {
  user_id: number
  user_name: string
  timezone: string
  weekly_hours_json: string
  updated_at: string
}

interface ExceptionRow {
  id: string
  user_id: number
  date: string
  is_unavailable: number
  slots_json: string
  reason: string
  created_at: string
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function mapEventTypeRow(row: EventTypeRow): EventType {
  const hostUsers = safeParseJson<Array<UserLite>>(row.host_users_json, [])
  const fallbackHosts: Array<UserLite> =
    hostUsers.length > 0
      ? hostUsers
      : [
          {
            userid: row.owner_id,
            nickname: row.owner_name || `用户#${row.owner_id}`,
            avatar: row.owner_avatar || undefined,
          },
        ]

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    durationMinutes: row.duration_minutes,
    bufferBeforeMinutes: row.buffer_before_minutes,
    bufferAfterMinutes: row.buffer_after_minutes,
    dailyLimit: row.daily_limit,
    minNoticeHours: row.min_notice_hours,
    maxAdvanceDays: row.max_advance_days,
    meetingType: (row.meeting_type as MeetingType) || 'online',
    meetingLocation: row.meeting_location,
    assignmentMode: (row.assignment_mode as AssignmentMode) || 'individual',
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    ownerAvatar: row.owner_avatar,
    hostUsers: fallbackHosts,
    customQuestions: safeParseJson<Array<CustomQuestion>>(
      row.custom_questions_json,
      [],
    ),
    color: row.color || '#84c56a',
    isActive: row.is_active === 1,
    timezone: row.timezone || DEFAULT_TIMEZONE,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapBookingRow(row: BookingRow): Booking {
  return {
    id: row.id,
    bookingCode: row.booking_code,
    manageToken: row.manage_token,
    eventTypeId: row.event_type_id,
    eventTitle: row.event_title,
    eventSlug: row.event_slug,
    durationMinutes: row.duration_minutes,
    bufferBeforeMinutes: row.buffer_before_minutes,
    bufferAfterMinutes: row.buffer_after_minutes,
    meetingType: (row.meeting_type as MeetingType) || 'online',
    meetingLocation: row.meeting_location,
    hostUserId: row.host_user_id,
    hostUserName: row.host_user_name,
    hostUserAvatar: row.host_user_avatar,
    guestName: row.guest_name,
    guestContact: row.guest_contact,
    guestEmail: row.guest_email,
    guestPhone: row.guest_phone,
    guestNotes: row.guest_notes,
    answers: safeParseJson<Record<string, string>>(row.answers_json, {}),
    hostNotes: row.host_notes,
    startTime: row.start_time,
    endTime: row.end_time,
    timezone: row.timezone || DEFAULT_TIMEZONE,
    status: (row.status as BookingStatus) || 'confirmed',
    cancelReason: row.cancel_reason,
    cancelledBy: (row.cancelled_by as '' | 'guest' | 'host') || '',
    reminderSentAt: row.reminder_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** 构造对外最小脱敏预约类型 */
export function toPublicEventType(ev: EventType): PublicEventType {
  const hostDisplayName =
    ev.assignmentMode === 'round_robin' && ev.hostUsers.length > 1
      ? `${ev.ownerName || ev.hostUsers[0]?.nickname || '团队顾问'} 等 ${ev.hostUsers.length} 位成员轮值接待`
      : ev.ownerName || ev.hostUsers[0]?.nickname || '专属顾问'

  const meetingLocationHint =
    ev.meetingType === 'online'
      ? '预约确认后展示线上会议链接'
      : ev.meetingType === 'phone'
        ? '电话沟通（预约确认后查看号码）'
        : ev.meetingLocation || '线下面谈'

  return {
    slug: ev.slug,
    title: ev.title,
    description: ev.description,
    durationMinutes: ev.durationMinutes,
    meetingType: ev.meetingType,
    meetingLocationHint,
    assignmentMode: ev.assignmentMode,
    hostDisplayName,
    customQuestions: ev.customQuestions,
    color: ev.color,
    timezone: ev.timezone,
    maxAdvanceDays: ev.maxAdvanceDays,
    minNoticeHours: ev.minNoticeHours,
  }
}

/** 构造对外最小脱敏预约详情（不含内部 hostNotes、hostUserId 等敏感字段） */
export function toPublicBookingDetail(booking: Booking): PublicBookingDetail {
  return {
    bookingCode: booking.bookingCode,
    manageToken: booking.manageToken,
    eventSlug: booking.eventSlug,
    eventTitle: booking.eventTitle,
    durationMinutes: booking.durationMinutes,
    meetingType: booking.meetingType,
    meetingLocation: booking.meetingLocation,
    hostDisplayName: booking.hostUserName,
    guestName: booking.guestName,
    guestContact: booking.guestContact,
    guestNotes: booking.guestNotes,
    answers: booking.answers,
    startTime: booking.startTime,
    endTime: booking.endTime,
    timezone: booking.timezone,
    status: booking.status,
    cancelReason: booking.cancelReason,
    icsUrl: `/apps/bookings/api/public/manage/${encodeURIComponent(booking.manageToken)}/ics`,
    createdAt: booking.createdAt,
  }
}

// ---- Settings / Bot Config ----

export function getBotConfig(): {
  userid: number | null
  token: string | null
  name: string
} {
  const db = getDb()
  const row = db
    .prepare("SELECT value FROM sys_settings WHERE key = 'bot_config'")
    .get() as { value: string } | undefined
  if (!row) return { userid: null, token: null, name: '预约排期助手' }
  const parsed = safeParseJson<{
    userid?: number | null
    token?: string | null
    name?: string
  }>(row.value, {})
  return {
    userid: parsed.userid ?? null,
    token: parsed.token ?? null,
    name: parsed.name || '预约排期助手',
  }
}

export function setBotConfig(cfg: {
  userid: number | null
  token: string
  name: string
}): void {
  const db = getDb()
  db.prepare(
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('bot_config', ?)",
  ).run(JSON.stringify(cfg))
}

// ---- Event Types ----

export function listEventTypesForUser(user: AuthUser): Array<EventType> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM event_types ORDER BY is_active DESC, created_at DESC')
    .all() as Array<EventTypeRow>

  const nowIso = new Date().toISOString()
  const upcomingRows = db
    .prepare(
      `SELECT event_type_id, COUNT(*) AS cnt FROM bookings
       WHERE status = 'confirmed' AND end_time >= ?
       GROUP BY event_type_id`,
    )
    .all(nowIso) as Array<{ event_type_id: string; cnt: number }>
  const countMap = new Map(upcomingRows.map((r) => [r.event_type_id, r.cnt]))

  const all = rows.map((r) => {
    const ev = mapEventTypeRow(r)
    ev.upcomingCount = countMap.get(ev.id) ?? 0
    return ev
  })

  if (user.isAdmin) return all
  return all.filter(
    (ev) =>
      ev.ownerId === user.userid ||
      ev.createdBy === user.userid ||
      ev.hostUsers.some((h) => h.userid === user.userid),
  )
}

export function getEventTypeById(id: string): EventType | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM event_types WHERE id = ?')
    .get(id) as EventTypeRow | undefined
  return row ? mapEventTypeRow(row) : null
}

export function getEventTypeBySlug(slug: string): EventType | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM event_types WHERE slug = ?')
    .get(slug.trim().toLowerCase()) as EventTypeRow | undefined
  return row ? mapEventTypeRow(row) : null
}

export interface CreateEventTypeInput {
  slug: string
  title: string
  description?: string
  durationMinutes: number
  bufferBeforeMinutes?: number
  bufferAfterMinutes?: number
  dailyLimit?: number
  minNoticeHours?: number
  maxAdvanceDays?: number
  meetingType: MeetingType
  meetingLocation?: string
  assignmentMode: AssignmentMode
  hostUsers?: Array<UserLite>
  customQuestions?: Array<CustomQuestion>
  color?: string
  isActive?: boolean
  timezone?: string
}

export function createEventType(
  input: CreateEventTypeInput,
  user: AuthUser,
): EventType {
  const db = getDb()
  const slug = normalizeSlug(input.slug)
  if (!slug || slug.length < 2) {
    throw new BookingValidationError('公开链接标识 slug 至少需要 2 个字母或数字')
  }

  const dup = db
    .prepare('SELECT id FROM event_types WHERE slug = ?')
    .get(slug) as { id: string } | undefined
  if (dup) {
    throw new BookingValidationError(`公开链接标识「${slug}」已被占用`, 'SLUG_EXISTS')
  }

  const nowIso = new Date().toISOString()
  const id = `evt_${crypto.randomBytes(8).toString('hex')}`
  const tz =
    input.timezone && isValidTimezone(input.timezone)
      ? input.timezone
      : process.env.BOOKINGS_DEFAULT_TIMEZONE?.trim() || DEFAULT_TIMEZONE

  const selfUser: UserLite = {
    userid: user.userid,
    nickname: user.nickname,
    email: user.email,
    avatar: user.avatar,
  }

  const hostUsers: Array<UserLite> =
    input.assignmentMode === 'round_robin' &&
    input.hostUsers &&
    input.hostUsers.length > 0
      ? dedupeHostUsers(input.hostUsers)
      : [selfUser]

  const primaryHost = hostUsers[0] ?? selfUser

  db.prepare(`
    INSERT INTO event_types (
      id, slug, title, description,
      duration_minutes, buffer_before_minutes, buffer_after_minutes,
      daily_limit, min_notice_hours, max_advance_days,
      meeting_type, meeting_location, assignment_mode,
      owner_id, owner_name, owner_avatar,
      host_users_json, custom_questions_json,
      color, is_active, timezone,
      created_by, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?,
      ?, ?, ?,
      ?, ?, ?
    )
  `).run(
    id,
    slug,
    input.title.trim(),
    (input.description ?? '').trim(),
    input.durationMinutes,
    Math.max(0, input.bufferBeforeMinutes ?? 0),
    Math.max(0, input.bufferAfterMinutes ?? 10),
    Math.max(0, input.dailyLimit ?? 8),
    Math.max(0, input.minNoticeHours ?? 2),
    Math.max(1, input.maxAdvanceDays ?? 30),
    input.meetingType,
    (input.meetingLocation ?? '').trim(),
    input.assignmentMode,
    primaryHost.userid,
    primaryHost.nickname,
    primaryHost.avatar ?? '',
    JSON.stringify(hostUsers),
    JSON.stringify(input.customQuestions ?? []),
    input.color || '#84c56a',
    input.isActive === false ? 0 : 1,
    tz,
    user.userid,
    nowIso,
    nowIso,
  )

  return getEventTypeById(id)!
}

export function updateEventType(
  id: string,
  patch: Partial<CreateEventTypeInput>,
): EventType | null {
  const existing = getEventTypeById(id)
  if (!existing) return null

  const db = getDb()
  let nextSlug = existing.slug
  if (patch.slug !== undefined) {
    const normalized = normalizeSlug(patch.slug)
    if (!normalized || normalized.length < 2) {
      throw new BookingValidationError('公开链接标识 slug 至少需要 2 个字母或数字')
    }
    if (normalized !== existing.slug) {
      const dup = db
        .prepare('SELECT id FROM event_types WHERE slug = ? AND id != ?')
        .get(normalized, id) as { id: string } | undefined
      if (dup) {
        throw new BookingValidationError(
          `公开链接标识「${normalized}」已被占用`,
          'SLUG_EXISTS',
        )
      }
      nextSlug = normalized
    }
  }

  const nextMode = patch.assignmentMode ?? existing.assignmentMode
  let nextHosts =
    patch.hostUsers !== undefined
      ? dedupeHostUsers(patch.hostUsers)
      : existing.hostUsers
  if (nextHosts.length === 0) {
    nextHosts = [
      {
        userid: existing.ownerId,
        nickname: existing.ownerName,
        avatar: existing.ownerAvatar || undefined,
      },
    ]
  }
  if (nextMode === 'individual' && nextHosts.length > 1) {
    nextHosts = [nextHosts[0]]
  }

  const primaryHost = nextHosts[0]
  const nextTz =
    patch.timezone && isValidTimezone(patch.timezone)
      ? patch.timezone
      : existing.timezone

  const nowIso = new Date().toISOString()

  db.prepare(`
    UPDATE event_types SET
      slug = ?,
      title = ?,
      description = ?,
      duration_minutes = ?,
      buffer_before_minutes = ?,
      buffer_after_minutes = ?,
      daily_limit = ?,
      min_notice_hours = ?,
      max_advance_days = ?,
      meeting_type = ?,
      meeting_location = ?,
      assignment_mode = ?,
      owner_id = ?,
      owner_name = ?,
      owner_avatar = ?,
      host_users_json = ?,
      custom_questions_json = ?,
      color = ?,
      is_active = ?,
      timezone = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    nextSlug,
    patch.title !== undefined ? patch.title.trim() : existing.title,
    patch.description !== undefined
      ? patch.description.trim()
      : existing.description,
    patch.durationMinutes ?? existing.durationMinutes,
    patch.bufferBeforeMinutes !== undefined
      ? Math.max(0, patch.bufferBeforeMinutes)
      : existing.bufferBeforeMinutes,
    patch.bufferAfterMinutes !== undefined
      ? Math.max(0, patch.bufferAfterMinutes)
      : existing.bufferAfterMinutes,
    patch.dailyLimit !== undefined
      ? Math.max(0, patch.dailyLimit)
      : existing.dailyLimit,
    patch.minNoticeHours !== undefined
      ? Math.max(0, patch.minNoticeHours)
      : existing.minNoticeHours,
    patch.maxAdvanceDays !== undefined
      ? Math.max(1, patch.maxAdvanceDays)
      : existing.maxAdvanceDays,
    patch.meetingType ?? existing.meetingType,
    patch.meetingLocation !== undefined
      ? patch.meetingLocation.trim()
      : existing.meetingLocation,
    nextMode,
    primaryHost.userid,
    primaryHost.nickname,
    primaryHost.avatar ?? '',
    JSON.stringify(nextHosts),
    JSON.stringify(patch.customQuestions ?? existing.customQuestions),
    patch.color ?? existing.color,
    patch.isActive !== undefined
      ? patch.isActive
        ? 1
        : 0
      : existing.isActive
        ? 1
        : 0,
    nextTz,
    nowIso,
    id,
  )

  return getEventTypeById(id)
}

export function deleteEventType(id: string): boolean {
  const db = getDb()
  const activeCount = (
    db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM bookings WHERE event_type_id = ? AND status = 'confirmed'",
      )
      .get(id) as { cnt: number }
  ).cnt
  if (activeCount > 0) {
    throw new BookingValidationError(
      `该预约类型下仍有 ${activeCount} 条未完成的预约，请先停用或处理完相关预约后再删除`,
      'HAS_ACTIVE_BOOKINGS',
    )
  }

  // 先检查是否有历史记录引用外键；若存在历史记录则先清理或阻断，这里支持删除无未完成预约的类型
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM bookings WHERE event_type_id = ?').run(id)
    const info = db.prepare('DELETE FROM event_types WHERE id = ?').run(id)
    return info.changes > 0
  })
  return tx()
}

function dedupeHostUsers(list: Array<UserLite>): Array<UserLite> {
  const seen = new Set<number>()
  const out: Array<UserLite> = []
  for (const u of list) {
    const id = Number(u.userid)
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    out.push({
      userid: id,
      nickname: u.nickname?.trim() || `用户#${id}`,
      email: u.email,
      avatar: u.avatar,
    })
  }
  return out
}

// ---- Availability ----

export function getAvailabilityForUser(
  userId: number,
  fallbackName = '',
): AvailabilitySchedule {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM availability_schedules WHERE user_id = ?')
    .get(userId) as AvailabilityRow | undefined

  const defaultTz =
    process.env.BOOKINGS_DEFAULT_TIMEZONE?.trim() || DEFAULT_TIMEZONE

  if (!row) {
    return {
      userId,
      userName: fallbackName || `用户#${userId}`,
      timezone: defaultTz,
      weeklyHours: defaultWeeklyHours(),
      updatedAt: new Date().toISOString(),
    }
  }

  return {
    userId: row.user_id,
    userName: row.user_name || fallbackName || `用户#${userId}`,
    timezone: isValidTimezone(row.timezone) ? row.timezone : defaultTz,
    weeklyHours: safeParseJson<WeeklyHours>(
      row.weekly_hours_json,
      defaultWeeklyHours(),
    ),
    updatedAt: row.updated_at,
  }
}

export function saveAvailabilityForUser(params: {
  userId: number
  userName: string
  timezone: string
  weeklyHours: WeeklyHours
}): AvailabilitySchedule {
  const db = getDb()
  const tz = isValidTimezone(params.timezone)
    ? params.timezone
    : DEFAULT_TIMEZONE
  const nowIso = new Date().toISOString()

  const normalized: WeeklyHours = {}
  for (let d = 0; d <= 6; d++) {
    const key = String(d)
    const list = Array.isArray(params.weeklyHours[key])
      ? params.weeklyHours[key]
      : []
    normalized[key] = list
      .filter((r) => r && r.start && r.end && r.start < r.end)
      .sort((a, b) => a.start.localeCompare(b.start))
  }

  db.prepare(`
    INSERT INTO availability_schedules (
      user_id, user_name, timezone, weekly_hours_json, updated_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      user_name = excluded.user_name,
      timezone = excluded.timezone,
      weekly_hours_json = excluded.weekly_hours_json,
      updated_at = excluded.updated_at
  `).run(
    params.userId,
    params.userName,
    tz,
    JSON.stringify(normalized),
    nowIso,
  )

  return getAvailabilityForUser(params.userId, params.userName)
}

export function listExceptionsForUser(
  userId: number,
): Array<AvailabilityException> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM availability_exceptions WHERE user_id = ? ORDER BY date ASC',
    )
    .all(userId) as Array<ExceptionRow>
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    date: r.date,
    isUnavailable: r.is_unavailable === 1,
    slots: safeParseJson<Array<TimeRange>>(r.slots_json, []),
    reason: r.reason,
    createdAt: r.created_at,
  }))
}

export function upsertExceptionForUser(params: {
  userId: number
  date: string
  isUnavailable?: boolean
  slots?: Array<TimeRange>
  reason?: string
}): AvailabilityException {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
    throw new BookingValidationError('日期格式必须为 YYYY-MM-DD')
  }
  const db = getDb()
  const nowIso = new Date().toISOString()
  const id = `exc_${crypto.randomBytes(8).toString('hex')}`
  const isUnavail = params.isUnavailable === false ? 0 : 1
  const slotsJson = JSON.stringify(isUnavail ? [] : (params.slots ?? []))

  db.prepare(`
    INSERT INTO availability_exceptions (
      id, user_id, date, is_unavailable, slots_json, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET
      is_unavailable = excluded.is_unavailable,
      slots_json = excluded.slots_json,
      reason = excluded.reason
  `).run(
    id,
    params.userId,
    params.date,
    isUnavail,
    slotsJson,
    (params.reason ?? '').trim(),
    nowIso,
  )

  const row = db
    .prepare(
      'SELECT * FROM availability_exceptions WHERE user_id = ? AND date = ?',
    )
    .get(params.userId, params.date) as ExceptionRow

  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    isUnavailable: row.is_unavailable === 1,
    slots: safeParseJson<Array<TimeRange>>(row.slots_json, []),
    reason: row.reason,
    createdAt: row.created_at,
  }
}

export function deleteExceptionForUser(userId: number, id: string): boolean {
  const db = getDb()
  const info = db
    .prepare('DELETE FROM availability_exceptions WHERE id = ? AND user_id = ?')
    .run(id, userId)
  return info.changes > 0
}

// ---- Slots Calculation (Multi-Host + Round-Robin Aware) ----

function getUserExceptionForDate(
  userId: number,
  date: string,
): AvailabilityException | null {
  const db = getDb()
  const row = db
    .prepare(
      'SELECT * FROM availability_exceptions WHERE user_id = ? AND date = ?',
    )
    .get(userId, date) as ExceptionRow | undefined
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    isUnavailable: row.is_unavailable === 1,
    slots: safeParseJson<Array<TimeRange>>(row.slots_json, []),
    reason: row.reason,
    createdAt: row.created_at,
  }
}

function getHostConfirmedBookingsAroundDate(
  hostUserId: number,
  date: string,
): Array<{
  id: string
  startTime: string
  endTime: string
  bufferBeforeMinutes: number
  bufferAfterMinutes: number
  status: string
  eventTypeId: string
}> {
  const db = getDb()
  const fromIso = `${addDaysIsoDate(date, -2)}T00:00:00.000Z`
  const toIso = `${addDaysIsoDate(date, 2)}T23:59:59.999Z`
  const rows = db
    .prepare(
      `SELECT id, start_time, end_time, buffer_before_minutes, buffer_after_minutes, status, event_type_id
       FROM bookings
       WHERE host_user_id = ? AND status = 'confirmed'
         AND end_time >= ? AND start_time <= ?`,
    )
    .all(hostUserId, fromIso, toIso) as Array<{
    id: string
    start_time: string
    end_time: string
    buffer_before_minutes: number
    buffer_after_minutes: number
    status: string
    event_type_id: string
  }>
  return rows.map((r) => ({
    id: r.id,
    startTime: r.start_time,
    endTime: r.end_time,
    bufferBeforeMinutes: r.buffer_before_minutes,
    bufferAfterMinutes: r.buffer_after_minutes,
    status: r.status,
    eventTypeId: r.event_type_id,
  }))
}

function getCandidateHosts(eventType: EventType): Array<UserLite> {
  if (eventType.assignmentMode === 'round_robin' && eventType.hostUsers.length > 0) {
    return eventType.hostUsers
  }
  return [
    {
      userid: eventType.ownerId,
      nickname: eventType.ownerName || `用户#${eventType.ownerId}`,
      avatar: eventType.ownerAvatar || undefined,
    },
  ]
}

export function computeEventTypeDaySlotsWithHosts(params: {
  eventType: EventType
  date: string
  restrictToHostId?: number
  excludeBookingId?: string
  now?: Date
}): {
  slots: Array<TimeSlot>
  slotHostsMap: Map<string, Set<number>>
} {
  const { eventType, date, restrictToHostId, excludeBookingId, now } = params
  if (!eventType.isActive && !restrictToHostId) {
    return { slots: [], slotHostsMap: new Map() }
  }

  const hosts = restrictToHostId
    ? getCandidateHosts(eventType).filter((h) => h.userid === restrictToHostId)
    : getCandidateHosts(eventType)

  const effectiveHosts =
    hosts.length > 0
      ? hosts
      : restrictToHostId
        ? [{ userid: restrictToHostId, nickname: `用户#${restrictToHostId}` }]
        : []

  const slotMap = new Map<string, TimeSlot>()
  const slotHostsMap = new Map<string, Set<number>>()

  for (const host of effectiveHosts) {
    const sched = getAvailabilityForUser(host.userid, host.nickname)
    const exception = getUserExceptionForDate(host.userid, date)
    const existing = getHostConfirmedBookingsAroundDate(host.userid, date)

    const userSlots = computeUserDaySlots({
      date,
      timezone: eventType.timezone || sched.timezone || DEFAULT_TIMEZONE,
      durationMinutes: eventType.durationMinutes,
      bufferBeforeMinutes: eventType.bufferBeforeMinutes,
      bufferAfterMinutes: eventType.bufferAfterMinutes,
      minNoticeHours: eventType.minNoticeHours,
      maxAdvanceDays: eventType.maxAdvanceDays,
      dailyLimit: eventType.dailyLimit,
      weeklyHours: sched.weeklyHours,
      exception,
      existingBookings: existing,
      eventTypeId: eventType.id,
      excludeBookingId,
      now,
    })

    for (const s of userSlots) {
      if (!slotMap.has(s.startTime)) {
        slotMap.set(s.startTime, s)
      }
      let set = slotHostsMap.get(s.startTime)
      if (!set) {
        set = new Set<number>()
        slotHostsMap.set(s.startTime, set)
      }
      set.add(host.userid)
    }
  }

  const slots = Array.from(slotMap.values()).sort((a, b) =>
    a.startTime.localeCompare(b.startTime),
  )
  return { slots, slotHostsMap }
}

// ---- Transactional Booking Creation & Reschedule ----

function allocateBookingCode(year: string): string {
  const db = getDb()
  const key = `booking_seq_${year}`
  const row = db
    .prepare('SELECT value FROM sys_settings WHERE key = ?')
    .get(key) as { value: string } | undefined
  const next = (row ? Number.parseInt(row.value, 10) || 0 : 0) + 1
  db.prepare(
    'INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?, ?)',
  ).run(key, String(next))
  return `BK-${year}${String(next).padStart(4, '0')}`
}

function getRecentConfirmedCounts(
  hostIds: Array<number>,
  now: Date,
): Map<number, number> {
  const db = getDb()
  const sinceIso = new Date(now.getTime() - 30 * 86_400_000).toISOString()
  const map = new Map<number, number>()
  for (const id of hostIds) map.set(id, 0)
  if (hostIds.length === 0) return map

  const placeholders = hostIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT host_user_id, COUNT(*) AS cnt FROM bookings
       WHERE host_user_id IN (${placeholders})
         AND status IN ('confirmed', 'completed')
         AND created_at >= ?
       GROUP BY host_user_id`,
    )
    .all(...hostIds, sinceIso) as Array<{ host_user_id: number; cnt: number }>
  for (const r of rows) {
    map.set(r.host_user_id, r.cnt)
  }
  return map
}

export interface CreatePublicBookingInput {
  slug: string
  startTime: string // ISO UTC
  guestName: string
  guestContact: string
  guestNotes?: string
  answers?: Record<string, string>
  now?: Date
}

/**
 * 事务性创建预约（BEGIN IMMEDIATE）：
 * 防止高并发下同一接待人同一时间槽被多人超卖，同时自动执行团队轮询（Round-Robin）分配。
 */
export function createBookingTransactional(
  input: CreatePublicBookingInput,
): Booking {
  const db = getDb()

  const runTx = db.transaction(() => {
    const now = input.now ?? new Date()
    const eventType = getEventTypeBySlug(input.slug)
    if (!eventType || !eventType.isActive) {
      throw new BookingValidationError('该预约类型不存在或已暂停预约', 'EVENT_NOT_FOUND')
    }

    const startDate = new Date(input.startTime)
    if (Number.isNaN(startDate.getTime())) {
      throw new BookingValidationError('预约开始时间格式无效')
    }
    const normalizedStartIso = startDate.toISOString()
    const tz = eventType.timezone || DEFAULT_TIMEZONE
    const dateInTz = getZonedParts(startDate, tz).isoDate

    // 校验必填自定义问题
    const answers = input.answers ?? {}
    for (const q of eventType.customQuestions) {
      if (q.required && !String(answers[q.id] ?? '').trim()) {
        throw new BookingValidationError(`请填写必填项：${q.label}`)
      }
    }

    // 实时重算当日可用时间槽与空闲接待人
    const { slots, slotHostsMap } = computeEventTypeDaySlotsWithHosts({
      eventType,
      date: dateInTz,
      now,
    })

    const matchedSlot = slots.find((s) => s.startTime === normalizedStartIso)
    const availableHostIds = slotHostsMap.get(normalizedStartIso)
    if (!matchedSlot || !availableHostIds || availableHostIds.size === 0) {
      throw new SlotConflictError('该时间槽已被预约或不可用，请刷新后选择其他时段')
    }

    const candidates = getCandidateHosts(eventType)
    let chosenHost: UserLite | null = null
    if (eventType.assignmentMode === 'round_robin' && candidates.length > 1) {
      const counts = getRecentConfirmedCounts(
        candidates.map((c) => c.userid),
        now,
      )
      chosenHost = pickRoundRobinHost({
        hosts: candidates,
        availableHostIds,
        recentBookingCounts: counts,
      })
    } else {
      chosenHost =
        candidates.find((c) => availableHostIds.has(c.userid)) ?? null
    }

    if (!chosenHost) {
      throw new SlotConflictError('当前时段所有接待人均已有安排，请选择其他时间')
    }

    const year = dateInTz.slice(0, 4)
    const bookingCode = allocateBookingCode(year)
    const id = `bk_${crypto.randomBytes(8).toString('hex')}`
    const manageToken = `mng_${crypto.randomBytes(16).toString('hex')}`
    const nowIso = now.toISOString()

    const contact = input.guestContact.trim()
    const isEmail = contact.includes('@')

    db.prepare(`
      INSERT INTO bookings (
        id, booking_code, manage_token,
        event_type_id, event_title, event_slug,
        duration_minutes, buffer_before_minutes, buffer_after_minutes,
        meeting_type, meeting_location,
        host_user_id, host_user_name, host_user_avatar,
        guest_name, guest_contact, guest_email, guest_phone, guest_notes,
        answers_json, host_notes,
        start_time, end_time, timezone,
        status, cancel_reason, cancelled_by, reminder_sent_at,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?
      )
    `).run(
      id,
      bookingCode,
      manageToken,
      eventType.id,
      eventType.title,
      eventType.slug,
      eventType.durationMinutes,
      eventType.bufferBeforeMinutes,
      eventType.bufferAfterMinutes,
      eventType.meetingType,
      eventType.meetingLocation,
      chosenHost.userid,
      chosenHost.nickname,
      chosenHost.avatar ?? '',
      input.guestName.trim(),
      contact,
      isEmail ? contact : '',
      isEmail ? '' : contact,
      (input.guestNotes ?? '').trim(),
      JSON.stringify(answers),
      '',
      matchedSlot.startTime,
      matchedSlot.endTime,
      tz,
      'confirmed',
      '',
      '',
      null,
      nowIso,
      nowIso,
    )

    return getBookingById(id)!
  })

  return runTx.immediate()
}

/**
 * 事务性改期（BEGIN IMMEDIATE）：
 * 排除当前预约本身后，重新校验原接待人在新时间槽无冲突并更新。
 */
export function rescheduleBookingTransactional(params: {
  bookingId: string
  newStartTime: string
  now?: Date
}): Booking {
  const db = getDb()

  const runTx = db.transaction(() => {
    const now = params.now ?? new Date()
    const existing = getBookingById(params.bookingId)
    if (!existing) {
      throw new BookingValidationError('预约记录不存在', 'NOT_FOUND')
    }
    if (existing.status !== 'confirmed') {
      throw new BookingValidationError('仅「已确认」状态的预约支持改期')
    }

    const eventType = getEventTypeById(existing.eventTypeId)
    if (!eventType) {
      throw new BookingValidationError('关联的预约类型不存在')
    }

    const startDate = new Date(params.newStartTime)
    if (Number.isNaN(startDate.getTime())) {
      throw new BookingValidationError('新的预约时间格式无效')
    }
    const normalizedStartIso = startDate.toISOString()
    const tz = existing.timezone || eventType.timezone || DEFAULT_TIMEZONE
    const dateInTz = getZonedParts(startDate, tz).isoDate

    const { slots } = computeEventTypeDaySlotsWithHosts({
      eventType,
      date: dateInTz,
      restrictToHostId: existing.hostUserId,
      excludeBookingId: existing.id,
      now,
    })

    const matched = slots.find((s) => s.startTime === normalizedStartIso)
    if (!matched) {
      throw new SlotConflictError('所选新时间槽与已有日程冲突或不可用，请重新选择')
    }

    const nowIso = now.toISOString()
    db.prepare(`
      UPDATE bookings
      SET start_time = ?, end_time = ?, reminder_sent_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(matched.startTime, matched.endTime, nowIso, existing.id)

    return getBookingById(existing.id)!
  })

  return runTx.immediate()
}

// ---- Booking Reads & Mutations ----

export function getBookingById(id: string): Booking | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM bookings WHERE id = ?')
    .get(id) as BookingRow | undefined
  return row ? mapBookingRow(row) : null
}

export function getBookingByManageToken(token: string): Booking | null {
  if (!token || token.length < 8) return null
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM bookings WHERE manage_token = ?')
    .get(token.trim()) as BookingRow | undefined
  return row ? mapBookingRow(row) : null
}

export function updateBookingStatus(params: {
  id: string
  status: 'completed' | 'cancelled'
  cancelReason?: string
  cancelledBy?: 'guest' | 'host'
}): Booking | null {
  const existing = getBookingById(params.id)
  if (!existing) return null
  const db = getDb()
  const nowIso = new Date().toISOString()

  if (params.status === 'cancelled') {
    db.prepare(`
      UPDATE bookings
      SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ?
      WHERE id = ?
    `).run(
      (params.cancelReason ?? '').trim(),
      params.cancelledBy ?? 'host',
      nowIso,
      params.id,
    )
  } else {
    db.prepare(`
      UPDATE bookings
      SET status = 'completed', updated_at = ?
      WHERE id = ?
    `).run(nowIso, params.id)
  }

  return getBookingById(params.id)
}

export function updateBookingHostNotes(
  id: string,
  hostNotes: string,
): Booking | null {
  const existing = getBookingById(id)
  if (!existing) return null
  const db = getDb()
  db.prepare('UPDATE bookings SET host_notes = ?, updated_at = ? WHERE id = ?').run(
    hostNotes.trim(),
    new Date().toISOString(),
    id,
  )
  return getBookingById(id)
}

export interface ListBookingsFilter {
  tab?: 'upcoming' | 'completed' | 'cancelled' | 'all'
  scope?: 'mine' | 'all'
  eventTypeId?: string
  kpiFilter?: 'all' | 'today' | 'next7' | 'month' | 'cancelled'
  keyword?: string
  now?: Date
}

export function listBookingsForUser(
  user: AuthUser,
  filter: ListBookingsFilter = {},
): {
  items: Array<Booking>
  kpi: BookingsKpi
  counts: BookingTabCounts
} {
  const db = getDb()
  const now = filter.now ?? new Date()
  const tz = process.env.BOOKINGS_DEFAULT_TIMEZONE?.trim() || DEFAULT_TIMEZONE
  const todayIso = getZonedParts(now, tz).isoDate
  const monthPrefix = todayIso.slice(0, 7)
  const next7EndIso = addDaysIsoDate(todayIso, 7)

  const useAll = user.isAdmin && filter.scope !== 'mine'
  const rawRows = useAll
    ? (db
        .prepare('SELECT * FROM bookings ORDER BY start_time ASC')
        .all() as Array<BookingRow>)
    : (db
        .prepare(
          'SELECT * FROM bookings WHERE host_user_id = ? ORDER BY start_time ASC',
        )
        .all(user.userid) as Array<BookingRow>)

  const scoped = rawRows.map(mapBookingRow)

  // KPI 与状态计数基于当前权限范围计算
  let todayPending = 0
  let next7Days = 0
  let thisMonthTotal = 0
  let cancelledCount = 0

  const counts: BookingTabCounts = {
    upcoming: 0,
    completed: 0,
    cancelled: 0,
    all: scoped.length,
  }

  for (const b of scoped) {
    const bDate = getZonedParts(new Date(b.startTime), b.timezone || tz).isoDate

    if (b.status === 'confirmed') {
      counts.upcoming += 1
      if (bDate === todayIso) todayPending += 1
      if (bDate >= todayIso && bDate <= next7EndIso) next7Days += 1
    } else if (b.status === 'completed') {
      counts.completed += 1
    } else if (b.status === 'cancelled') {
      counts.cancelled += 1
      cancelledCount += 1
    }

    if (bDate.startsWith(monthPrefix)) {
      thisMonthTotal += 1
    }
  }

  const cancelRate =
    scoped.length > 0
      ? Math.round((cancelledCount / scoped.length) * 1000) / 10
      : 0

  const kpi: BookingsKpi = {
    todayPending,
    next7Days,
    thisMonthTotal,
    cancelRate,
    cancelledCount,
    totalCount: scoped.length,
  }

  // 应用筛选条件
  let filtered = scoped

  if (filter.kpiFilter && filter.kpiFilter !== 'all') {
    filtered = filtered.filter((b) => {
      const bDate = getZonedParts(new Date(b.startTime), b.timezone || tz).isoDate
      if (filter.kpiFilter === 'today') {
        return b.status === 'confirmed' && bDate === todayIso
      }
      if (filter.kpiFilter === 'next7') {
        return (
          b.status === 'confirmed' && bDate >= todayIso && bDate <= next7EndIso
        )
      }
      if (filter.kpiFilter === 'month') {
        return bDate.startsWith(monthPrefix)
      }
      if (filter.kpiFilter === 'cancelled') {
        return b.status === 'cancelled'
      }
      return true
    })
  } else if (filter.tab && filter.tab !== 'all') {
    filtered = filtered.filter((b) => {
      if (filter.tab === 'upcoming') return b.status === 'confirmed'
      if (filter.tab === 'completed') return b.status === 'completed'
      if (filter.tab === 'cancelled') return b.status === 'cancelled'
      return true
    })
  }

  if (filter.eventTypeId && filter.eventTypeId !== 'all') {
    filtered = filtered.filter((b) => b.eventTypeId === filter.eventTypeId)
  }

  if (filter.keyword?.trim()) {
    const q = filter.keyword.trim().toLowerCase()
    filtered = filtered.filter(
      (b) =>
        b.bookingCode.toLowerCase().includes(q) ||
        b.eventTitle.toLowerCase().includes(q) ||
        b.guestName.toLowerCase().includes(q) ||
        b.guestContact.toLowerCase().includes(q) ||
        b.hostUserName.toLowerCase().includes(q),
    )
  }

  // 即将到来按开始时间升序，历史（已完成/已取消/全部）按开始时间降序方便查阅
  if (filter.tab === 'completed' || filter.tab === 'cancelled') {
    filtered.sort((a, b) => b.startTime.localeCompare(a.startTime))
  } else {
    filtered.sort((a, b) => a.startTime.localeCompare(b.startTime))
  }

  return { items: filtered, kpi, counts }
}

export function countTodayPendingForUser(userId: number, now = new Date()): number {
  const db = getDb()
  const tz = process.env.BOOKINGS_DEFAULT_TIMEZONE?.trim() || DEFAULT_TIMEZONE
  const todayIso = getZonedParts(now, tz).isoDate
  const rows = db
    .prepare(
      "SELECT start_time, timezone FROM bookings WHERE host_user_id = ? AND status = 'confirmed'",
    )
    .all(userId) as Array<{ start_time: string; timezone: string }>
  return rows.filter(
    (r) => getZonedParts(new Date(r.start_time), r.timezone || tz).isoDate === todayIso,
  ).length
}

/** 原子扫描并领取即将在 15 分钟内开始的待提醒预约（避免定时任务重入重复提醒） */
export function claimDuePreMeetingReminders(now = new Date()): Array<Booking> {
  const db = getDb()
  const nowIso = now.toISOString()
  const horizonIso = new Date(now.getTime() + 15 * 60_000).toISOString()

  const tx = db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT * FROM bookings
         WHERE status = 'confirmed'
           AND reminder_sent_at IS NULL
           AND start_time > ?
           AND start_time <= ?
         ORDER BY start_time ASC`,
      )
      .all(nowIso, horizonIso) as Array<BookingRow>

    if (rows.length === 0) return [] as Array<Booking>

    const updateStmt = db.prepare(
      'UPDATE bookings SET reminder_sent_at = ?, updated_at = ? WHERE id = ?',
    )
    for (const r of rows) {
      updateStmt.run(nowIso, nowIso, r.id)
    }

    return rows.map((r) => ({
      ...mapBookingRow(r),
      reminderSentAt: nowIso,
    }))
  })

  return tx.immediate()
}
