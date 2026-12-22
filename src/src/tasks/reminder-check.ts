import { defineTask } from 'nitro/task'
import { runReminderCheck } from '#/lib/reminder-job'

export default defineTask({
  meta: {
    name: 'timesheet:reminder-check',
    description: '每分钟检查并发送工时漏填定时提醒',
  },
  async run() {
    const result = await runReminderCheck()
    if (result.due) {
      console.log('[timesheet] reminder-check:', JSON.stringify(result))
    }
    return { result }
  },
})
