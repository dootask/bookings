import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import {
  DEFAULT_TIMEZONE,
  addDaysIsoDate,
  defaultWeeklyHours,
  getZonedParts,
  zonedLocalToUtc,
} from '#/lib/slots'

const DB_SYMBOL = Symbol.for('bookings.db.singleton')

function resolveDbPath(): string {
  if (process.env.BOOKINGS_DB_PATH) {
    return process.env.BOOKINGS_DB_PATH
  }
  const prodDir = '/app/data'
  if (process.env.NODE_ENV === 'production' || fs.existsSync(prodDir)) {
    return path.join(prodDir, 'bookings.db')
  }
  return path.join(process.cwd(), 'data', 'bookings.db')
}

function initSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  db.exec(`
    CREATE TABLE IF NOT EXISTS event_types (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      duration_minutes INTEGER NOT NULL DEFAULT 30,
      buffer_before_minutes INTEGER NOT NULL DEFAULT 0,
      buffer_after_minutes INTEGER NOT NULL DEFAULT 10,
      daily_limit INTEGER NOT NULL DEFAULT 8,
      min_notice_hours INTEGER NOT NULL DEFAULT 2,
      max_advance_days INTEGER NOT NULL DEFAULT 30,
      meeting_type TEXT NOT NULL DEFAULT 'online',
      meeting_location TEXT NOT NULL DEFAULT '',
      assignment_mode TEXT NOT NULL DEFAULT 'individual',
      owner_id INTEGER NOT NULL DEFAULT 1,
      owner_name TEXT NOT NULL DEFAULT '',
      owner_avatar TEXT NOT NULL DEFAULT '',
      host_users_json TEXT NOT NULL DEFAULT '[]',
      custom_questions_json TEXT NOT NULL DEFAULT '[]',
      color TEXT NOT NULL DEFAULT '#84c56a',
      is_active INTEGER NOT NULL DEFAULT 1,
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      created_by INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_event_types_owner
      ON event_types(owner_id, is_active);

    CREATE TABLE IF NOT EXISTS availability_schedules (
      user_id INTEGER PRIMARY KEY,
      user_name TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      weekly_hours_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS availability_exceptions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      is_unavailable INTEGER NOT NULL DEFAULT 1,
      slots_json TEXT NOT NULL DEFAULT '[]',
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(user_id, date)
    );

    CREATE INDEX IF NOT EXISTS idx_avail_exceptions_user_date
      ON availability_exceptions(user_id, date);

    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      booking_code TEXT NOT NULL UNIQUE,
      manage_token TEXT NOT NULL UNIQUE,
      event_type_id TEXT NOT NULL REFERENCES event_types(id) ON DELETE RESTRICT,
      event_title TEXT NOT NULL,
      event_slug TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      buffer_before_minutes INTEGER NOT NULL DEFAULT 0,
      buffer_after_minutes INTEGER NOT NULL DEFAULT 0,
      meeting_type TEXT NOT NULL DEFAULT 'online',
      meeting_location TEXT NOT NULL DEFAULT '',
      host_user_id INTEGER NOT NULL,
      host_user_name TEXT NOT NULL DEFAULT '',
      host_user_avatar TEXT NOT NULL DEFAULT '',
      guest_name TEXT NOT NULL,
      guest_contact TEXT NOT NULL,
      guest_email TEXT NOT NULL DEFAULT '',
      guest_phone TEXT NOT NULL DEFAULT '',
      guest_notes TEXT NOT NULL DEFAULT '',
      answers_json TEXT NOT NULL DEFAULT '{}',
      host_notes TEXT NOT NULL DEFAULT '',
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      status TEXT NOT NULL DEFAULT 'confirmed',
      cancel_reason TEXT NOT NULL DEFAULT '',
      cancelled_by TEXT NOT NULL DEFAULT '',
      reminder_sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bookings_host_status_start
      ON bookings(host_user_id, status, start_time);

    CREATE INDEX IF NOT EXISTS idx_bookings_event_status_start
      ON bookings(event_type_id, status, start_time);

    CREATE INDEX IF NOT EXISTS idx_bookings_status_start
      ON bookings(status, start_time);

    CREATE TABLE IF NOT EXISTS sys_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
}

function seedBookingsIfEmpty(db: Database.Database): void {
  if (process.env.BOOKINGS_SKIP_SEED === 'true') return
  const cnt = (
    db.prepare('SELECT COUNT(*) AS cnt FROM event_types').get() as {
      cnt: number
    }
  ).cnt
  if (cnt > 0) return

  const tz = process.env.BOOKINGS_DEFAULT_TIMEZONE?.trim() || DEFAULT_TIMEZONE
  const now = new Date()
  const nowIso = now.toISOString()
  const todayParts = getZonedParts(now, tz)
  const today = todayParts.isoDate
  const year = today.slice(0, 4)

  // 计算今日稍后（至少比当前晚 2 小时，否则放到今日 16:00 或明日 10:00）
  const todayLaterStart = new Date(now.getTime() + 2 * 3_600_000)
  todayLaterStart.setUTCMinutes(0, 0, 0)
  const todayLaterEnd = new Date(todayLaterStart.getTime() + 30 * 60_000)

  const tomorrowIso = addDaysIsoDate(today, 1)
  const tomorrowStart = zonedLocalToUtc(tomorrowIso, '10:00', tz)
  const tomorrowEnd = new Date(tomorrowStart.getTime() + 45 * 60_000)

  const plus3Iso = addDaysIsoDate(today, 3)
  const plus3Start = zonedLocalToUtc(plus3Iso, '15:00', tz)
  const plus3End = new Date(plus3Start.getTime() + 15 * 60_000)

  const yesterdayIso = addDaysIsoDate(today, -1)
  const yesterdayStart = zonedLocalToUtc(yesterdayIso, '14:30', tz)
  const yesterdayEnd = new Date(yesterdayStart.getTime() + 30 * 60_000)

  const holidayDate = addDaysIsoDate(today, 12)

  const insertEventType = db.prepare(`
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
  `)

  const insertAvail = db.prepare(`
    INSERT OR IGNORE INTO availability_schedules (
      user_id, user_name, timezone, weekly_hours_json, updated_at
    ) VALUES (?, ?, ?, ?, ?)
  `)

  const insertException = db.prepare(`
    INSERT OR IGNORE INTO availability_exceptions (
      id, user_id, date, is_unavailable, slots_json, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const insertBooking = db.prepare(`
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
  `)

  const weeklyJson = JSON.stringify(defaultWeeklyHours())

  const tx = db.transaction(() => {
    // 默认工作时段模板（周一至周五 09:30-12:00, 14:00-18:00）
    insertAvail.run(1, '张明（解决方案顾问）', tz, weeklyJson, nowIso)
    insertAvail.run(2, '陈思远（技术面试官）', tz, weeklyJson, nowIso)
    insertAvail.run(3, '林晓雨（客户成功经理）', tz, weeklyJson, nowIso)

    // 1 条示例不可用日
    insertException.run(
      'exc_demo_001',
      1,
      holidayDate,
      1,
      '[]',
      '季度客户峰会外出（全天不可约）',
      nowIso,
    )

    // 3 个预置演示预约类型
    insertEventType.run(
      'evt_demo_001',
      'product-demo-30m',
      '30分钟产品演示',
      '面向企业客户与团队负责人，30 分钟深度演示 DooTask 协同办公、私有化部署与插件生态方案。',
      30,
      5,
      10,
      8,
      1,
      30,
      'online',
      'https://meet.dootask.com/demo-room',
      'round_robin',
      1,
      '张明（解决方案顾问）',
      '',
      JSON.stringify([
        { userid: 1, nickname: '张明（解决方案顾问）' },
        { userid: 3, nickname: '林晓雨（客户成功经理）' },
      ]),
      JSON.stringify([
        {
          id: 'q_company',
          label: '公司 / 团队名称',
          type: 'text',
          required: true,
          placeholder: '例如：星辰科技有限公司',
        },
        {
          id: 'q_scale',
          label: '团队人数规模',
          type: 'select',
          required: true,
          options: ['50人以内', '50-200人', '200-1000人', '1000人以上'],
        },
        {
          id: 'q_focus',
          label: '重点关注的业务场景',
          type: 'textarea',
          required: false,
          placeholder: '例如：私有化部署、IM 协同、审批或 AI 助手集成',
        },
      ]),
      '#84c56a',
      1,
      tz,
      1,
      nowIso,
      nowIso,
    )

    insertEventType.run(
      'evt_demo_002',
      'tech-interview-45m',
      '45分钟技术面',
      '研发岗位一线技术面试（含架构设计、工程实践与代码思路探讨），请提前 5 分钟调试麦克风与屏幕共享。',
      45,
      10,
      15,
      4,
      2,
      21,
      'online',
      'https://meet.dootask.com/interview-tech',
      'round_robin',
      2,
      '陈思远（技术面试官）',
      '',
      JSON.stringify([
        { userid: 2, nickname: '陈思远（技术面试官）' },
        { userid: 1, nickname: '张明（解决方案顾问）' },
      ]),
      JSON.stringify([
        {
          id: 'q_role',
          label: '应聘岗位方向',
          type: 'select',
          required: true,
          options: ['全栈工程师 (TS/Node)', '前端资深工程师', '后端架构师 (Go)', 'AI 应用工程师'],
        },
        {
          id: 'q_portfolio',
          label: 'GitHub / 作品集或简历链接',
          type: 'text',
          required: false,
          placeholder: 'https://github.com/...',
        },
      ]),
      '#2f7ae5',
      1,
      tz,
      1,
      nowIso,
      nowIso,
    )

    insertEventType.run(
      'evt_demo_003',
      'quick-consult-15m',
      '15分钟快速咨询',
      '适合老客户技术支持排查、版本升级答疑或商务报价快速沟通，支持电话直连或线上快会。',
      15,
      0,
      5,
      12,
      1,
      14,
      'phone',
      '400-820-6688 转 802（预约成功后顾问将准时致电）',
      'individual',
      1,
      '张明（解决方案顾问）',
      '',
      JSON.stringify([{ userid: 1, nickname: '张明（解决方案顾问）' }]),
      JSON.stringify([
        {
          id: 'q_topic',
          label: '本次咨询核心问题',
          type: 'text',
          required: true,
          placeholder: '简述您想了解或排查的问题',
        },
      ]),
      '#f5a524',
      1,
      tz,
      1,
      nowIso,
      nowIso,
    )

    // 4 条示例预约记录（含今日 / 未来 / 已完成）
    insertBooking.run(
      'bk_demo_001',
      `BK-${year}0001`,
      'mng_demo_token_0001_a8f9c2e1',
      'evt_demo_001',
      '30分钟产品演示',
      'product-demo-30m',
      30,
      5,
      10,
      'online',
      'https://meet.dootask.com/demo-room',
      1,
      '张明（解决方案顾问）',
      '',
      '周晨曦',
      'zhouchenxi@xingchen.io',
      'zhouchenxi@xingchen.io',
      '138-0013-8801',
      '希望重点看私有化 Docker 部署和 SSO 单点登录方案。',
      JSON.stringify({
        q_company: '星辰智能科技',
        q_scale: '200-1000人',
        q_focus: '私有化部署、权限隔离与审批流集成',
      }),
      '客户预算明确，会前已同步发送产品白皮书。',
      todayLaterStart.toISOString(),
      todayLaterEnd.toISOString(),
      tz,
      'confirmed',
      '',
      '',
      null,
      nowIso,
      nowIso,
    )

    insertBooking.run(
      'bk_demo_002',
      `BK-${year}0002`,
      'mng_demo_token_0002_b7d4e6f2',
      'evt_demo_002',
      '45分钟技术面',
      'tech-interview-45m',
      45,
      10,
      15,
      'online',
      'https://meet.dootask.com/interview-tech',
      2,
      '陈思远（技术面试官）',
      '',
      '陆嘉禾',
      'lujiahe.dev@gmail.com',
      'lujiahe.dev@gmail.com',
      '139-2201-7742',
      '已准备好个人开源项目演示环境。',
      JSON.stringify({
        q_role: '全栈工程师 (TS/Node)',
        q_portfolio: 'https://github.com/lujiahe-dev',
      }),
      '简历通过初筛，重点考察 TypeScript 工程化与 SQLite/容器实战经验。',
      tomorrowStart.toISOString(),
      tomorrowEnd.toISOString(),
      tz,
      'confirmed',
      '',
      '',
      null,
      nowIso,
      nowIso,
    )

    insertBooking.run(
      'bk_demo_003',
      `BK-${year}0003`,
      'mng_demo_token_0003_c5a3d8b9',
      'evt_demo_003',
      '15分钟快速咨询',
      'quick-consult-15m',
      15,
      0,
      5,
      'phone',
      '400-820-6688 转 802（预约成功后顾问将准时致电）',
      1,
      '张明（解决方案顾问）',
      '',
      '何明远',
      '136-5509-1024',
      '',
      '136-5509-1024',
      '咨询企业版从 1.10 升级到 1.11 插件协议的注意事项。',
      JSON.stringify({
        q_topic: '升级 1.11 应用令牌迁移清单',
      }),
      '',
      plus3Start.toISOString(),
      plus3End.toISOString(),
      tz,
      'confirmed',
      '',
      '',
      null,
      nowIso,
      nowIso,
    )

    insertBooking.run(
      'bk_demo_004',
      `BK-${year}0004`,
      'mng_demo_token_0004_d9e1f4c7',
      'evt_demo_001',
      '30分钟产品演示',
      'product-demo-30m',
      30,
      5,
      10,
      'online',
      'https://meet.dootask.com/demo-room',
      3,
      '林晓雨（客户成功经理）',
      '',
      '苏婉晴',
      'suwanqing@yunfan.cn',
      'suwanqing@yunfan.cn',
      '137-8890-3312',
      '云帆互联采购部，评估年度协同工具替换。',
      JSON.stringify({
        q_company: '云帆互联科技',
        q_scale: '50-200人',
        q_focus: '项目管理、日程预约与合同台账',
      }),
      '已完成演示，客户非常满意预约与合同插件，下周二提交正式报价单。',
      yesterdayStart.toISOString(),
      yesterdayEnd.toISOString(),
      tz,
      'completed',
      '',
      '',
      yesterdayStart.toISOString(),
      nowIso,
      nowIso,
    )

    db.prepare(
      'INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?, ?)',
    ).run(`booking_seq_${year}`, '4')
  })

  tx()
}

export function getDb(): Database.Database {
  const g = globalThis as unknown as Record<
    symbol,
    Database.Database | undefined
  >
  if (g[DB_SYMBOL]) {
    return g[DB_SYMBOL]!
  }

  const dbPath = resolveDbPath()
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new Database(dbPath)
  initSchema(db)
  seedBookingsIfEmpty(db)

  g[DB_SYMBOL] = db
  return db
}

export function resetDbForTesting(options?: {
  seed?: boolean
}): Database.Database {
  const g = globalThis as unknown as Record<
    symbol,
    Database.Database | undefined
  >
  if (g[DB_SYMBOL]) {
    try {
      g[DB_SYMBOL]!.close()
    } catch {
      // ignore
    }
  }
  const db = new Database(':memory:')
  initSchema(db)
  if (options?.seed) {
    seedBookingsIfEmpty(db)
  }
  g[DB_SYMBOL] = db
  return db
}
