import { defineTask } from 'nitro/task'
import { runReminderScan } from '#/lib/dootask-server'

export default defineTask({
  meta: {
    name: 'bookings:reminder-scan',
    description: '每分钟扫描即将在 15 分钟内开始的预约并推送机器人会前提醒',
  },
  async run() {
    const result = await runReminderScan()
    if (result.scanned > 0) {
      console.log('[bookings] reminder-scan:', JSON.stringify(result))
    }
    return { result }
  },
})
