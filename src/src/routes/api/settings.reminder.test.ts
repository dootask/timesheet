import { createFileRoute } from '@tanstack/react-router'
import { handleSendTestReminder } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/settings/reminder/test')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handleSendTestReminder(request),
    },
  },
})
