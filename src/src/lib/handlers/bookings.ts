import { z } from 'zod'
import {
  badRequest,
  canAccessBooking,
  canManageEventType,
  conflict,
  forbidden,
  notFound,
  readJson,
  requireUser,
  tokenFrom,
} from '#/lib/auth'
import {
  dispatchBookingNotification,
  ensureBot,
  runReminderScan,
} from '#/lib/dootask-server'
import {
  createShortCsvDownloadToken,
  createShortXlsxDownloadToken,
  resolveShortDownloadToken,
} from '#/lib/downloads'
import { buildBookingsCsv, buildBookingsXlsx } from '#/lib/export'
import {
  BookingValidationError,
  SlotConflictError,
  computeEventTypeDaySlotsWithHosts,
  createBookingTransactional,
  createEventType,
  deleteEventType,
  deleteExceptionForUser,
  getAvailabilityForUser,
  getBookingById,
  getBookingByManageToken,
  getBotConfig,
  getEventTypeById,
  getEventTypeBySlug,
  listBookingsForUser,
  listEventTypesForUser,
  listExceptionsForUser,
  rescheduleBookingTransactional,
  saveAvailabilityForUser,
  toPublicBookingDetail,
  toPublicEventType,
  updateBookingHostNotes,
  updateBookingStatus,
  updateEventType,
  upsertExceptionForUser,
} from '#/lib/repo/bookings'
import {
  ALLOWED_DURATIONS,
  DEFAULT_TIMEZONE,
  buildIcsContent,
  getZonedParts,
  isValidTimezone,
} from '#/lib/slots'

const customQuestionSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(120),
  type: z.enum(['text', 'textarea', 'select']).default('text'),
  required: z.boolean().default(false),
  placeholder: z.string().max(120).optional(),
  options: z.array(z.string().min(1).max(80)).max(20).optional(),
})

const userLiteSchema = z.object({
  userid: z.number().int().positive(),
  nickname: z.string().min(1).max(80),
  email: z.string().optional(),
  avatar: z.string().optional(),
})

const createEventTypeSchema = z.object({
  slug: z.string().min(2).max(64),
  title: z.string().min(1, '请填写预约类型名称').max(120),
  description: z.string().max(1000).optional(),
  durationMinutes: z
    .number()
    .int()
    .refine(
      (v) => (ALLOWED_DURATIONS as readonly number[]).includes(v),
      '时长仅支持 15 / 30 / 45 / 60 / 90 分钟',
    ),
  bufferBeforeMinutes: z.number().int().min(0).max(120).optional(),
  bufferAfterMinutes: z.number().int().min(0).max(120).optional(),
  dailyLimit: z.number().int().min(0).max(100).optional(),
  minNoticeHours: z.number().int().min(0).max(168).optional(),
  maxAdvanceDays: z.number().int().min(1).max(180).optional(),
  meetingType: z.enum(['online', 'phone', 'in_person']).default('online'),
  meetingLocation: z.string().max(500).optional(),
  assignmentMode: z.enum(['individual', 'round_robin']).default('individual'),
  hostUsers: z.array(userLiteSchema).max(50).optional(),
  customQuestions: z.array(customQuestionSchema).max(15).optional(),
  color: z.string().max(24).optional(),
  isActive: z.boolean().optional(),
  timezone: z.string().max(64).optional(),
})

const updateEventTypeSchema = createEventTypeSchema.partial()

const timeRangeSchema = z.object({
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
})

const saveAvailabilitySchema = z.object({
  timezone: z.string().min(2).max(64),
  weeklyHours: z.record(z.string(), z.array(timeRangeSchema)),
})

const upsertExceptionSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式需为 YYYY-MM-DD'),
  isUnavailable: z.boolean().optional().default(true),
  slots: z.array(timeRangeSchema).optional(),
  reason: z.string().max(200).optional(),
})

const createPublicBookingSchema = z.object({
  slug: z.string().min(2).max(64),
  startTime: z.string().min(10),
  guestName: z.string().min(1, '请填写您的姓名').max(80),
  guestContact: z.string().min(3, '请填写邮箱或手机号').max(120),
  guestNotes: z.string().max(1000).optional(),
  answers: z.record(z.string(), z.string().max(1000)).optional(),
})

const patchBookingSchema = z.object({
  action: z.enum(['complete', 'cancel', 'reschedule', 'notes']),
  startTime: z.string().optional(),
  cancelReason: z.string().max(500).optional(),
  hostNotes: z.string().max(2000).optional(),
})

const patchPublicManageSchema = z.object({
  action: z.enum(['reschedule', 'cancel']),
  startTime: z.string().optional(),
  cancelReason: z.string().max(500).optional(),
})

// ---- Internal Handlers (Bearer Token Required) ----

export async function handleGetMe(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const token = tokenFrom(request)
  // 顺带异步初始化机器人（不阻塞首屏）
  void ensureBot(token).catch(() => {})

  const { kpi, counts } = listBookingsForUser(user, {
    scope: user.isAdmin ? 'all' : 'mine',
  })
  const bot = getBotConfig()
  const defaultTimezone =
    process.env.BOOKINGS_DEFAULT_TIMEZONE?.trim() || DEFAULT_TIMEZONE

  return Response.json({
    user,
    kpi,
    counts,
    defaultTimezone,
    botReady: Boolean(bot.token),
  })
}

export async function handleListBookings(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const tab = (url.searchParams.get('tab') || 'upcoming') as
    | 'upcoming'
    | 'completed'
    | 'cancelled'
    | 'all'
  const scope = (url.searchParams.get('scope') ||
    (user.isAdmin ? 'all' : 'mine')) as 'mine' | 'all'
  const eventTypeId = url.searchParams.get('eventTypeId') || 'all'
  const kpiFilter = (url.searchParams.get('kpiFilter') || 'all') as
    | 'all'
    | 'today'
    | 'next7'
    | 'month'
    | 'cancelled'
  const keyword = url.searchParams.get('keyword') || ''

  const result = listBookingsForUser(user, {
    tab,
    scope,
    eventTypeId,
    kpiFilter,
    keyword,
  })
  return Response.json(result)
}

export async function handleGetBooking(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const booking = getBookingById(id)
  if (!booking) return notFound('预约记录不存在')
  if (!canAccessBooking(user, booking)) {
    return forbidden('无权查看他人的预约记录')
  }

  const eventType = getEventTypeById(booking.eventTypeId)
  return Response.json({ booking, eventType })
}

export async function handlePatchBooking(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const existing = getBookingById(id)
  if (!existing) return notFound('预约记录不存在')
  if (!canAccessBooking(user, existing)) {
    return forbidden('无权操作该预约记录')
  }

  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = patchBookingSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '参数校验失败',
      'VALIDATION_ERROR',
    )
  }

  const token = tokenFrom(request)
  const data = parsed.data

  try {
    if (data.action === 'notes') {
      const updated = updateBookingHostNotes(id, data.hostNotes ?? '')
      if (!updated) return notFound('预约记录不存在')
      return Response.json({ booking: updated })
    }

    if (data.action === 'complete') {
      const updated = updateBookingStatus({ id, status: 'completed' })
      if (!updated) return notFound('预约记录不存在')
      return Response.json({ booking: updated })
    }

    if (data.action === 'cancel') {
      const updated = updateBookingStatus({
        id,
        status: 'cancelled',
        cancelReason: data.cancelReason || '由接待方取消',
        cancelledBy: 'host',
      })
      if (!updated) return notFound('预约记录不存在')
      void dispatchBookingNotification({
        booking: updated,
        kind: 'cancelled',
        operatorToken: token,
      })
      return Response.json({ booking: updated })
    }

    if (data.action === 'reschedule') {
      if (!data.startTime) {
        return badRequest('改期必须提供新的 startTime')
      }
      const updated = rescheduleBookingTransactional({
        bookingId: id,
        newStartTime: data.startTime,
      })
      void dispatchBookingNotification({
        booking: updated,
        kind: 'rescheduled',
        operatorToken: token,
      })
      return Response.json({ booking: updated })
    }

    return badRequest('不支持的操作')
  } catch (e) {
    if (e instanceof SlotConflictError) return conflict(e.message, e.code)
    if (e instanceof BookingValidationError) return badRequest(e.message, e.code)
    return badRequest((e as Error).message)
  }
}

export async function handleExportBookings(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const body =
    (await readJson<{
      tab?: 'upcoming' | 'completed' | 'cancelled' | 'all'
      scope?: 'mine' | 'all'
      eventTypeId?: string
      kpiFilter?: 'all' | 'today' | 'next7' | 'month' | 'cancelled'
      keyword?: string
      format?: 'xlsx' | 'csv'
    }>(request)) ?? {}

  const format =
    url.searchParams.get('format') === 'csv' || body.format === 'csv'
      ? 'csv'
      : 'xlsx'

  const { items } = listBookingsForUser(user, {
    tab: body.tab ?? 'all',
    scope: body.scope ?? (user.isAdmin ? 'all' : 'mine'),
    eventTypeId: body.eventTypeId,
    kpiFilter: body.kpiFilter,
    keyword: body.keyword,
  })

  const dateStr = new Date().toISOString().slice(0, 10)
  if (format === 'csv') {
    const csv = buildBookingsCsv(items)
    const filename = `bookings-${dateStr}.csv`
    const dlToken = createShortCsvDownloadToken(csv, filename)
    return Response.json({
      url: `/apps/bookings/api/downloads/${dlToken}`,
      filename,
      count: items.length,
      format: 'csv',
    })
  }

  const xlsxBuffer = await buildBookingsXlsx(items)
  const filename = `bookings-${dateStr}.xlsx`
  const dlToken = createShortXlsxDownloadToken(xlsxBuffer, filename)
  return Response.json({
    url: `/apps/bookings/api/downloads/${dlToken}`,
    filename,
    count: items.length,
    format: 'xlsx',
  })
}

export async function handleDownloadByToken(token: string): Promise<Response> {
  const entry = resolveShortDownloadToken(token)
  if (!entry) return notFound('下载链接已过期或无效')

  if (entry.kind === 'xlsx') {
    return new Response(new Uint8Array(entry.xlsxBuffer ?? Buffer.alloc(0)), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(entry.filename)}`,
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  return new Response(entry.csvContent ?? '', {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(entry.filename)}`,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

// ---- Event Types Handlers ----

export async function handleListEventTypes(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const items = listEventTypesForUser(user)
  return Response.json({ items })
}

export async function handleCreateEventType(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = createEventTypeSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '参数校验失败',
      'VALIDATION_ERROR',
    )
  }

  try {
    const eventType = createEventType(parsed.data, user)
    return Response.json({ eventType }, { status: 201 })
  } catch (e) {
    if (e instanceof BookingValidationError) return badRequest(e.message, e.code)
    return badRequest((e as Error).message)
  }
}

export async function handleGetEventType(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const eventType = getEventTypeById(id)
  if (!eventType) return notFound('预约类型不存在')
  if (!canManageEventType(user, eventType)) {
    return forbidden('无权访问该预约类型')
  }
  return Response.json({ eventType })
}

export async function handleUpdateEventType(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const existing = getEventTypeById(id)
  if (!existing) return notFound('预约类型不存在')
  if (!canManageEventType(user, existing)) {
    return forbidden('无权修改该预约类型')
  }

  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = updateEventTypeSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '参数校验失败',
      'VALIDATION_ERROR',
    )
  }

  try {
    const updated = updateEventType(id, parsed.data)
    if (!updated) return notFound('预约类型不存在')
    return Response.json({ eventType: updated })
  } catch (e) {
    if (e instanceof BookingValidationError) return badRequest(e.message, e.code)
    return badRequest((e as Error).message)
  }
}

export async function handleDeleteEventType(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const existing = getEventTypeById(id)
  if (!existing) return notFound('预约类型不存在')
  if (!canManageEventType(user, existing)) {
    return forbidden('无权删除该预约类型')
  }

  try {
    deleteEventType(id)
    return Response.json({ ok: true })
  } catch (e) {
    if (e instanceof BookingValidationError) return badRequest(e.message, e.code)
    return badRequest((e as Error).message)
  }
}

// ---- Availability Handlers ----

export async function handleGetAvailability(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const schedule = getAvailabilityForUser(user.userid, user.nickname)
  const exceptions = listExceptionsForUser(user.userid)
  return Response.json({ schedule, exceptions })
}

export async function handleSaveAvailability(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = saveAvailabilitySchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '参数校验失败',
      'VALIDATION_ERROR',
    )
  }
  if (!isValidTimezone(parsed.data.timezone)) {
    return badRequest('不支持的时区标识')
  }

  const schedule = saveAvailabilityForUser({
    userId: user.userid,
    userName: user.nickname,
    timezone: parsed.data.timezone,
    weeklyHours: parsed.data.weeklyHours,
  })
  return Response.json({ schedule })
}

export async function handleUpsertException(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = upsertExceptionSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '参数校验失败',
      'VALIDATION_ERROR',
    )
  }

  try {
    const exception = upsertExceptionForUser({
      userId: user.userid,
      date: parsed.data.date,
      isUnavailable: parsed.data.isUnavailable,
      slots: parsed.data.slots,
      reason: parsed.data.reason,
    })
    return Response.json({ exception }, { status: 201 })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleDeleteException(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const ok = deleteExceptionForUser(user.userid, id)
  if (!ok) return notFound('例外日期记录不存在')
  return Response.json({ ok: true })
}

export async function handleScanRemindersNow(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user
  if (!user.isAdmin) return forbidden('仅管理员可手动触发扫描')

  const token = tokenFrom(request)
  const result = await runReminderScan({ operatorToken: token })
  return Response.json({ result })
}

// ---- Public Guest API Handlers (No Auth, Minimal Sanitized Fields) ----

export async function handlePublicGetEventType(
  slug: string,
): Promise<Response> {
  const ev = getEventTypeBySlug(slug)
  if (!ev || !ev.isActive) {
    return notFound('该预约链接不存在或已暂停预约', 'EVENT_NOT_FOUND')
  }
  return Response.json({ eventType: toPublicEventType(ev) })
}

export async function handlePublicGetSlots(
  request: Request,
  slug: string,
): Promise<Response> {
  const ev = getEventTypeBySlug(slug)
  if (!ev || !ev.isActive) {
    return notFound('该预约链接不存在或已暂停预约', 'EVENT_NOT_FOUND')
  }

  const url = new URL(request.url)
  const tz = ev.timezone || DEFAULT_TIMEZONE
  const dateParam =
    url.searchParams.get('date')?.trim() || getZonedParts(new Date(), tz).isoDate
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    return badRequest('日期参数格式必须为 YYYY-MM-DD')
  }

  // 若携带 manageToken（访客改期场景），限定原接待人并排除当前预约本身
  const manageToken = url.searchParams.get('manageToken')?.trim()
  let restrictToHostId: number | undefined
  let excludeBookingId: string | undefined
  if (manageToken) {
    const existing = getBookingByManageToken(manageToken)
    if (existing && existing.eventTypeId === ev.id) {
      restrictToHostId = existing.hostUserId
      excludeBookingId = existing.id
    }
  }

  const { slots } = computeEventTypeDaySlotsWithHosts({
    eventType: ev,
    date: dateParam,
    restrictToHostId,
    excludeBookingId,
  })

  return Response.json({
    date: dateParam,
    timezone: tz,
    slots,
  })
}

export async function handlePublicCreateBooking(
  request: Request,
): Promise<Response> {
  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = createPublicBookingSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '请完整填写预约信息',
      'VALIDATION_ERROR',
    )
  }

  try {
    const booking = createBookingTransactional({
      slug: parsed.data.slug,
      startTime: parsed.data.startTime,
      guestName: parsed.data.guestName,
      guestContact: parsed.data.guestContact,
      guestNotes: parsed.data.guestNotes,
      answers: parsed.data.answers,
    })

    // 异步推送机器人卡片给分配到的接待人
    void dispatchBookingNotification({ booking, kind: 'created' })

    return Response.json(
      { booking: toPublicBookingDetail(booking) },
      { status: 201 },
    )
  } catch (e) {
    if (e instanceof SlotConflictError) return conflict(e.message, e.code)
    if (e instanceof BookingValidationError) {
      return e.code === 'EVENT_NOT_FOUND'
        ? notFound(e.message, e.code)
        : badRequest(e.message, e.code)
    }
    return badRequest((e as Error).message)
  }
}

export async function handlePublicGetManage(token: string): Promise<Response> {
  const booking = getBookingByManageToken(token)
  if (!booking) {
    return notFound('预约凭证无效或不存在', 'BOOKING_NOT_FOUND')
  }
  const ev = getEventTypeById(booking.eventTypeId)
  return Response.json({
    booking: toPublicBookingDetail(booking),
    eventType: ev ? toPublicEventType(ev) : null,
  })
}

export async function handlePublicPatchManage(
  request: Request,
  token: string,
): Promise<Response> {
  const existing = getBookingByManageToken(token)
  if (!existing) {
    return notFound('预约凭证无效或不存在', 'BOOKING_NOT_FOUND')
  }

  const body = await readJson(request)
  if (!body) return badRequest('请求体必须为 JSON')
  const parsed = patchPublicManageSchema.safeParse(body)
  if (!parsed.success) {
    return badRequest(
      parsed.error.issues[0]?.message || '参数校验失败',
      'VALIDATION_ERROR',
    )
  }

  try {
    if (parsed.data.action === 'cancel') {
      if (existing.status === 'cancelled') {
        return Response.json({ booking: toPublicBookingDetail(existing) })
      }
      if (existing.status !== 'confirmed') {
        return badRequest('当前状态的预约不可取消')
      }
      const updated = updateBookingStatus({
        id: existing.id,
        status: 'cancelled',
        cancelReason: parsed.data.cancelReason || '访客自助取消',
        cancelledBy: 'guest',
      })
      if (!updated) return notFound('预约不存在')
      void dispatchBookingNotification({ booking: updated, kind: 'cancelled' })
      return Response.json({ booking: toPublicBookingDetail(updated) })
    }

    if (parsed.data.action === 'reschedule') {
      if (!parsed.data.startTime) {
        return badRequest('改期必须选择新的预约时间')
      }
      const updated = rescheduleBookingTransactional({
        bookingId: existing.id,
        newStartTime: parsed.data.startTime,
      })
      void dispatchBookingNotification({ booking: updated, kind: 'rescheduled' })
      return Response.json({ booking: toPublicBookingDetail(updated) })
    }

    return badRequest('不支持的操作')
  } catch (e) {
    if (e instanceof SlotConflictError) return conflict(e.message, e.code)
    if (e instanceof BookingValidationError) return badRequest(e.message, e.code)
    return badRequest((e as Error).message)
  }
}

export async function handlePublicDownloadIcs(
  token: string,
): Promise<Response> {
  const booking = getBookingByManageToken(token)
  if (!booking) {
    return notFound('预约凭证无效或不存在', 'BOOKING_NOT_FOUND')
  }
  const ics = buildIcsContent(booking)
  const filename = `${booking.bookingCode}.ics`
  return new Response(ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
