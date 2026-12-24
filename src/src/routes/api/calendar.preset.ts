import { createFileRoute } from '@tanstack/react-router'
import { handlePresetCalendar } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/calendar/preset')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handlePresetCalendar(request),
    },
  },
})
