import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { resetDbForTesting } from '#/lib/db'
import {
  runReminderScan,
  setBadgeSetterForTesting,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
} from '#/lib/dootask-server'
import {
  buildEmbedIframeCode,
  buildPublicManageUrl,
  parseEmbedSearchParams,
} from '#/lib/embed'
import {
  handleCreateEventType,
  handleDownloadByToken,
  handleExportBookings,
  handleGetAvailability,
  handleGetBooking,
  handleGetMe,
  handleListBookings,
  handleListEventTypes,
  handlePatchBooking,
  handlePublicCreateBooking,
  handlePublicDownloadIcs,
  handlePublicGetEventType,
  handlePublicGetManage,
  handlePublicGetSlots,
  handlePublicPatchManage,
} from '#/lib/handlers/bookings'
import {
  SlotConflictError,
  createBookingTransactional,
  createEventType,
  saveAvailabilityForUser,
  updateBookingHostNotes,
  upsertExceptionForUser,
} from '#/lib/repo/bookings'
import {
  buildIcsContent,
  computeUserDaySlots,
  defaultWeeklyHours,
  pickRoundRobinHost,
  zonedLocalToUtc,
} from '#/lib/slots'

const ADMIN_USER = {
  userid: 1,
  nickname: '管理员张明',
  email: 'admin@dootask.local',
  identity: ['admin'],
}

const HOST_B = {
  userid: 2,
  nickname: '顾问李华',
  email: 'lihua@dootask.local',
  identity: ['member'],
}

function authRequest(
  url: string,
  token: string | null,
  init?: RequestInit,
): Request {
  const headers = new Headers(init?.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  return new Request(url, { ...init, headers })
}

describe('Bookings Core Engine, Security & Export', () => {
  const sentMessages: Array<{ userid: number; text: string }> = []

  beforeEach(() => {
    sentMessages.length = 0
    resetDbForTesting({ seed: true })
    setTokenVerifierForTesting(async (token) => {
      if (token === 'admin-token') return ADMIN_USER
      if (token === 'host-b-token') return HOST_B
      return null
    })
    setNotifySenderForTesting(async (userid, text) => {
      sentMessages.push({ userid, text })
      return true
    })
    setBadgeSetterForTesting(async () => {})
  })

  afterEach(() => {
    setTokenVerifierForTesting(null)
    setNotifySenderForTesting(null)
    setBadgeSetterForTesting(null)
  })

  it('seeds 3 demo event types and 4 demo bookings on first startup', async () => {
    const evRes = await handleListEventTypes(
      authRequest('http://localhost/apps/bookings/api/event-types', 'admin-token'),
    )
    expect(evRes.status).toBe(200)
    const evData = (await evRes.json()) as { items: Array<{ slug: string }> }
    expect(evData.items.length).toBe(3)
    expect(evData.items.map((x) => x.slug).sort()).toEqual([
      'product-demo-30m',
      'quick-consult-15m',
      'tech-interview-45m',
    ])

    const bkRes = await handleListBookings(
      authRequest('http://localhost/apps/bookings/api/bookings?tab=all', 'admin-token'),
    )
    expect(bkRes.status).toBe(200)
    const bkData = (await bkRes.json()) as { items: Array<{ bookingCode: string }> }
    expect(bkData.items.length).toBe(4)
  })

  it('enforces HTTP 401 on all internal /api/* endpoints when Bearer token is missing or invalid', async () => {
    const endpoints: Array<() => Promise<Response>> = [
      () => handleGetMe(new Request('http://localhost/apps/bookings/api/me')),
      () =>
        handleListBookings(
          new Request('http://localhost/apps/bookings/api/bookings'),
        ),
      () =>
        handleListEventTypes(
          new Request('http://localhost/apps/bookings/api/event-types'),
        ),
      () =>
        handleGetAvailability(
          new Request('http://localhost/apps/bookings/api/availability'),
        ),
      () =>
        handleExportBookings(
          new Request('http://localhost/apps/bookings/api/bookings/export', {
            method: 'POST',
          }),
        ),
      () =>
        handleGetMe(
          authRequest(
            'http://localhost/apps/bookings/api/me',
            'invalid-token-xyz',
          ),
        ),
    ]

    for (const call of endpoints) {
      const res = await call()
      expect(res.status).toBe(401)
    }
  })

  it('enforces non-admin host isolation (403 on other hosts bookings)', async () => {
    // bk_demo_001 belongs to hostUserId=1; host B (userid=2) must get 403
    const res = await handleGetBooking(
      authRequest(
        'http://localhost/apps/bookings/api/bookings/bk_demo_001',
        'host-b-token',
      ),
      'bk_demo_001',
    )
    expect(res.status).toBe(403)

    // bk_demo_002 belongs to hostUserId=2; host B can view it
    const ownRes = await handleGetBooking(
      authRequest(
        'http://localhost/apps/bookings/api/bookings/bk_demo_002',
        'host-b-token',
      ),
      'bk_demo_002',
    )
    expect(ownRes.status).toBe(200)
  })

  it('computes conflict-free slots excluding buffers, exceptions, min notice and daily limit', () => {
    // 2027-01-04 is a Monday
    const monday = '2027-01-04'
    const now = zonedLocalToUtc('2027-01-04', '08:00', 'Asia/Shanghai')
    const existingStart = zonedLocalToUtc(monday, '10:00', 'Asia/Shanghai')
    const existingEnd = zonedLocalToUtc(monday, '10:30', 'Asia/Shanghai')

    const slots = computeUserDaySlots({
      date: monday,
      timezone: 'Asia/Shanghai',
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 15,
      minNoticeHours: 2, // earliest allowed = 10:00
      maxAdvanceDays: 30,
      dailyLimit: 8,
      weeklyHours: defaultWeeklyHours(),
      existingBookings: [
        {
          id: 'b1',
          startTime: existingStart.toISOString(),
          endTime: existingEnd.toISOString(),
          bufferBeforeMinutes: 0,
          bufferAfterMinutes: 15, // blocks up to 10:45
          status: 'confirmed',
        },
      ],
      now,
    })

    const labels = slots.map((s) => s.label)
    // 09:30 excluded by minNoticeHours (10:00)
    expect(labels).not.toContain('09:30')
    // 10:00 excluded by direct overlap
    expect(labels).not.toContain('10:00')
    // 10:30 excluded because existing booking has 15m after-buffer (until 10:45)
    expect(labels).not.toContain('10:30')
    // 11:00 is clear
    expect(labels).toContain('11:00')

    // Exception unavailable blocks all slots
    const blocked = computeUserDaySlots({
      date: monday,
      timezone: 'Asia/Shanghai',
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      minNoticeHours: 0,
      maxAdvanceDays: 30,
      dailyLimit: 8,
      weeklyHours: defaultWeeklyHours(),
      exception: { isUnavailable: true, slots: [] },
      existingBookings: [],
      now,
    })
    expect(blocked).toHaveLength(0)

    // Daily limit = 1 blocks day when 1 confirmed booking already exists
    const capped = computeUserDaySlots({
      date: monday,
      timezone: 'Asia/Shanghai',
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      minNoticeHours: 0,
      maxAdvanceDays: 30,
      dailyLimit: 1,
      weeklyHours: defaultWeeklyHours(),
      existingBookings: [
        {
          id: 'b1',
          startTime: existingStart.toISOString(),
          endTime: existingEnd.toISOString(),
          bufferBeforeMinutes: 0,
          bufferAfterMinutes: 0,
          status: 'confirmed',
        },
      ],
      now,
    })
    expect(capped).toHaveLength(0)
  })

  it('assigns round-robin hosts by least load and prevents double-booking transactionally (409)', async () => {
    resetDbForTesting({ seed: false })
    const admin = {
      userid: 1,
      nickname: '张明',
      isAdmin: true,
    }

    // Pure round-robin check
    const picked = pickRoundRobinHost({
      hosts: [
        { userid: 1, nickname: 'A' },
        { userid: 2, nickname: 'B' },
      ],
      availableHostIds: new Set([1, 2]),
      recentBookingCounts: new Map([
        [1, 3],
        [2, 1],
      ]),
    })
    expect(picked?.userid).toBe(2)

    // Create round-robin event type with 2 hosts
    saveAvailabilityForUser({
      userId: 1,
      userName: '张明',
      timezone: 'Asia/Shanghai',
      weeklyHours: defaultWeeklyHours(),
    })
    saveAvailabilityForUser({
      userId: 2,
      userName: '李华',
      timezone: 'Asia/Shanghai',
      weeklyHours: defaultWeeklyHours(),
    })

    createEventType(
      {
        slug: 'rr-demo',
        title: '团队轮询演示',
        durationMinutes: 30,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 0,
        dailyLimit: 8,
        minNoticeHours: 0,
        maxAdvanceDays: 60,
        meetingType: 'online',
        meetingLocation: 'https://meet.example.com/rr',
        assignmentMode: 'round_robin',
        hostUsers: [
          { userid: 1, nickname: '张明' },
          { userid: 2, nickname: '李华' },
        ],
      },
      admin,
    )

    // Pick next weekday (Monday 2027-01-04 10:00 Asia/Shanghai)
    const now = zonedLocalToUtc('2027-01-03', '09:00', 'Asia/Shanghai')
    const slotStart = zonedLocalToUtc('2027-01-04', '10:00', 'Asia/Shanghai').toISOString()

    const first = createBookingTransactional({
      slug: 'rr-demo',
      startTime: slotStart,
      guestName: '客户甲',
      guestContact: 'a@test.com',
      now,
    })
    expect(first.hostUserId).toBe(1)

    // Second booking on the SAME time slot assigns to Host 2 (least-loaded & free!)
    const second = createBookingTransactional({
      slug: 'rr-demo',
      startTime: slotStart,
      guestName: '客户乙',
      guestContact: 'b@test.com',
      now,
    })
    expect(second.hostUserId).toBe(2)

    // Third booking on the SAME time slot must fail with SlotConflictError (no host left!)
    expect(() =>
      createBookingTransactional({
        slug: 'rr-demo',
        startTime: slotStart,
        guestName: '客户丙',
        guestContact: 'c@test.com',
        now,
      }),
    ).toThrow(SlotConflictError)

    // Exception on Host 1 blocks Host 1 on 2027-01-05, so booking auto-routes to Host 2
    upsertExceptionForUser({
      userId: 1,
      date: '2027-01-05',
      isUnavailable: true,
      reason: '休假',
    })
    const day2Start = zonedLocalToUtc('2027-01-05', '10:00', 'Asia/Shanghai').toISOString()
    const third = createBookingTransactional({
      slug: 'rr-demo',
      startTime: day2Start,
      guestName: '客户丁',
      guestContact: 'd@test.com',
      now,
    })
    expect(third.hostUserId).toBe(2)
  })

  it('supports public booking, sanitized manage endpoint, reschedule, cancel, and .ics download', async () => {
    // Create an individual event type with minNoticeHours=0 via internal API
    const createEvRes = await handleCreateEventType(
      authRequest('http://localhost/apps/bookings/api/event-types', 'admin-token', {
        method: 'POST',
        body: JSON.stringify({
          slug: 'solo-consult',
          title: '1v1 顾问咨询',
          durationMinutes: 30,
          bufferBeforeMinutes: 0,
          bufferAfterMinutes: 0,
          minNoticeHours: 0,
          maxAdvanceDays: 30,
          meetingType: 'online',
          meetingLocation: 'https://meet.dootask.com/solo',
          assignmentMode: 'individual',
        }),
      }),
    )
    expect(createEvRes.status).toBe(201)

    // Public event type info must NOT expose internal ownerId or createdBy
    const pubEvRes = await handlePublicGetEventType('solo-consult')
    expect(pubEvRes.status).toBe(200)
    const pubEvBody = (await pubEvRes.json()) as { eventType: Record<string, unknown> }
    expect(pubEvBody.eventType.slug).toBe('solo-consult')
    expect(pubEvBody.eventType).not.toHaveProperty('ownerId')
    expect(pubEvBody.eventType).not.toHaveProperty('createdBy')

    // Find next available workday slot via public slots API
    let targetDate = ''
    let slots: Array<{ startTime: string; label: string }> = []
    for (let offset = 1; offset <= 7; offset++) {
      const d = new Date(Date.now() + offset * 86_400_000)
        .toISOString()
        .slice(0, 10)
      const sRes = await handlePublicGetSlots(
        new Request(
          `http://localhost/apps/bookings/api/public/event-types/solo-consult/slots?date=${d}`,
        ),
        'solo-consult',
      )
      const sData = (await sRes.json()) as {
        slots: Array<{ startTime: string; label: string }>
      }
      if (sData.slots.length >= 2) {
        targetDate = d
        slots = sData.slots
        break
      }
    }
    expect(targetDate).not.toBe('')
    expect(slots.length).toBeGreaterThanOrEqual(2)

    // Book slot[0] via public API
    const bkRes = await handlePublicCreateBooking(
      new Request('http://localhost/apps/bookings/api/public/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'solo-consult',
          startTime: slots[0].startTime,
          guestName: '王小川',
          guestContact: 'wang@client.com',
          guestNotes: '讨论年度合作',
        }),
      }),
    )
    expect(bkRes.status).toBe(201)
    const created = (await bkRes.json()) as {
      booking: {
        bookingCode: string
        manageToken: string
        icsUrl: string
        startTime: string
      }
    }
    expect(created.booking.bookingCode).toMatch(/^BK-\d{8}$/)
    expect(created.booking.manageToken).toMatch(/^mng_/)

    // Concurrent duplicate booking on slot[0] returns HTTP 409
    const dupRes = await handlePublicCreateBooking(
      new Request('http://localhost/apps/bookings/api/public/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'solo-consult',
          startTime: slots[0].startTime,
          guestName: '抢占者',
          guestContact: 'dup@client.com',
        }),
      }),
    )
    expect(dupRes.status).toBe(409)

    // Add internal host notes, then verify public manage endpoint strips hostNotes & hostUserId
    const listRes = await handleListBookings(
      authRequest(
        'http://localhost/apps/bookings/api/bookings?tab=all',
        'admin-token',
      ),
    )
    const listData = (await listRes.json()) as {
      items: Array<{ id: string; bookingCode: string }>
    }
    const createdRow = listData.items.find(
      (i) => i.bookingCode === created.booking.bookingCode,
    )!
    updateBookingHostNotes(createdRow.id, '机密内部备注：VIP大客户')

    const manageRes = await handlePublicGetManage(created.booking.manageToken)
    expect(manageRes.status).toBe(200)
    const manageBody = (await manageRes.json()) as {
      booking: Record<string, unknown>
    }
    expect(manageBody.booking).not.toHaveProperty('hostNotes')
    expect(manageBody.booking).not.toHaveProperty('hostUserId')

    // Download .ics calendar file
    const icsRes = await handlePublicDownloadIcs(created.booking.manageToken)
    expect(icsRes.status).toBe(200)
    expect(icsRes.headers.get('content-type')).toContain('text/calendar')
    const icsText = await icsRes.text()
    expect(icsText).toContain('BEGIN:VCALENDAR')
    expect(icsText).toContain('BEGIN:VEVENT')
    expect(icsText).toContain(created.booking.bookingCode)
    expect(icsText).toContain('END:VCALENDAR')

    // Guest reschedules to slot[1]
    const reschedRes = await handlePublicPatchManage(
      new Request(
        `http://localhost/apps/bookings/api/public/manage/${created.booking.manageToken}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'reschedule',
            startTime: slots[1].startTime,
          }),
        },
      ),
      created.booking.manageToken,
    )
    expect(reschedRes.status).toBe(200)
    const reschedData = (await reschedRes.json()) as {
      booking: { startTime: string }
    }
    expect(reschedData.booking.startTime).toBe(slots[1].startTime)

    // Guest cancels booking
    const cancelRes = await handlePublicPatchManage(
      new Request(
        `http://localhost/apps/bookings/api/public/manage/${created.booking.manageToken}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'cancel',
            cancelReason: '临时出差调整',
          }),
        },
      ),
      created.booking.manageToken,
    )
    expect(cancelRes.status).toBe(200)
    const cancelData = (await cancelRes.json()) as {
      booking: { status: string; cancelReason: string }
    }
    expect(cancelData.booking.status).toBe('cancelled')
    expect(cancelData.booking.cancelReason).toBe('临时出差调整')
  })

  it('generates embed iframe code with color-scheme and forwards embed params to manage URL', () => {
    const darkIframe = buildEmbedIframeCode(
      'https://work.example.com',
      'product-demo-30m',
      { hideHeader: true, theme: 'dark', lang: 'en' },
    )
    expect(darkIframe).toContain(
      'src="https://work.example.com/apps/bookings/b/product-demo-30m?embed=1&hideHeader=1&theme=dark&lang=en"',
    )
    expect(darkIframe).toContain('color-scheme:dark;')

    const autoIframe = buildEmbedIframeCode(
      'https://work.example.com',
      'product-demo-30m',
      { hideHeader: false, theme: 'auto', lang: '' },
    )
    expect(autoIframe).not.toContain('color-scheme:')

    const manageUrl = buildPublicManageUrl(
      'https://work.example.com',
      'mng_abc123',
      '?embed=1&hideHeader=1&theme=light&lang=zh&extra=ignored',
    )
    expect(manageUrl).toBe(
      'https://work.example.com/apps/bookings/manage/mng_abc123?embed=1&hideHeader=1&theme=light&lang=zh',
    )

    const parsed = parseEmbedSearchParams('?embed=1&hideHeader=1&theme=dark&lang=en')
    expect(parsed).toEqual({
      embed: true,
      hideHeader: true,
      theme: 'dark',
      lang: 'en',
    })
  })

  it('triggers 15-minute pre-meeting bot reminder once with .open-micro-app deep link', async () => {
    // Seeded bk_demo_001 starts ~2h from now; test reminder scan with custom now = startTime - 10min
    const getRes = await handleGetBooking(
      authRequest(
        'http://localhost/apps/bookings/api/bookings/bk_demo_001',
        'admin-token',
      ),
      'bk_demo_001',
    )
    const { booking } = (await getRes.json()) as {
      booking: { id: string; startTime: string; hostUserId: number }
    }
    const tenMinBefore = new Date(Date.parse(booking.startTime) - 10 * 60_000)

    const scan1 = await runReminderScan({ now: tenMinBefore })
    expect(scan1.scanned).toBe(1)
    expect(scan1.notified).toBe(1)
    expect(sentMessages).toHaveLength(1)
    expect(sentMessages[0].userid).toBe(booking.hostUserId)
    expect(sentMessages[0].text).toContain('会前 15 分钟提醒')
    expect(sentMessages[0].text).toContain('class="open-micro-app"')
    expect(sentMessages[0].text).toContain(`"bookingId":"${booking.id}"`)

    // Second scan at same timestamp must NOT duplicate reminder
    const scan2 = await runReminderScan({ now: tenMinBefore })
    expect(scan2.scanned).toBe(0)
    expect(sentMessages).toHaveLength(1)
  })

  it('exports real two-sheet .xlsx workbook and supports ?format=csv compatibility via 60s token', async () => {
    // 1. Export .xlsx
    const expRes = await handleExportBookings(
      authRequest(
        'http://localhost/apps/bookings/api/bookings/export',
        'admin-token',
        {
          method: 'POST',
          body: JSON.stringify({ tab: 'all', scope: 'all' }),
        },
      ),
    )
    expect(expRes.status).toBe(200)
    const expData = (await expRes.json()) as {
      url: string
      filename: string
      count: number
      format: string
    }
    expect(expData.format).toBe('xlsx')
    expect(expData.filename).toMatch(/^bookings-\d{4}-\d{2}-\d{2}\.xlsx$/)
    expect(expData.count).toBe(4)

    const token = expData.url.split('/').pop()!
    const dlRes = await handleDownloadByToken(token)
    expect(dlRes.status).toBe(200)
    expect(dlRes.headers.get('content-type')).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )

    const buf = Buffer.from(await dlRes.arrayBuffer())
    // PK zip magic header
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)

    const wb = XLSX.read(buf, { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['预约明细', '接待人统计汇总'])

    const detailRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      wb.Sheets['预约明细'],
    )
    const summaryRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      wb.Sheets['接待人统计汇总'],
    )
    expect(detailRows.length).toBe(4)
    expect(summaryRows.length).toBeGreaterThanOrEqual(3)

    // 2. Export ?format=csv compatibility
    const csvExpRes = await handleExportBookings(
      authRequest(
        'http://localhost/apps/bookings/api/bookings/export?format=csv',
        'admin-token',
        {
          method: 'POST',
          body: JSON.stringify({ tab: 'all', scope: 'all' }),
        },
      ),
    )
    expect(csvExpRes.status).toBe(200)
    const csvData = (await csvExpRes.json()) as { url: string; format: string }
    expect(csvData.format).toBe('csv')
    const csvDl = await handleDownloadByToken(csvData.url.split('/').pop()!)
    expect(csvDl.status).toBe(200)
    const csvText = await csvDl.text()
    expect(csvText).toContain('预约编号')
    expect(csvText).toContain('30分钟产品演示')
  })

  it('allows internal host to complete booking and updates status cleanly', async () => {
    const patchRes = await handlePatchBooking(
      authRequest(
        'http://localhost/apps/bookings/api/bookings/bk_demo_001',
        'admin-token',
        {
          method: 'PATCH',
          body: JSON.stringify({ action: 'complete' }),
        },
      ),
      'bk_demo_001',
    )
    expect(patchRes.status).toBe(200)
    const data = (await patchRes.json()) as { booking: { status: string } }
    expect(data.booking.status).toBe('completed')

    // ICS builder smoke check
    const ics = buildIcsContent({
      bookingCode: 'BK-20260001',
      eventTitle: '30分钟产品演示',
      startTime: '2026-12-26T02:00:00.000Z',
      endTime: '2026-12-26T02:30:00.000Z',
      meetingType: 'online',
      meetingLocation: 'https://meet.dootask.com/demo',
      hostUserName: '张明',
      guestName: '周晨曦',
      guestNotes: '测试备注',
      status: 'confirmed',
    })
    expect(ics).toContain('DTSTART:20261226T020000Z')
    expect(ics).toContain('DTEND:20261226T023000Z')
  })
})
