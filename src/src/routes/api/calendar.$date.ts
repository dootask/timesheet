import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteCalendar } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/calendar/$date')({
  server: {
    handlers: {
      DELETE: ({
        request,
        params,
      }: {
        request: Request
        params: { date: string }
      }) => handleDeleteCalendar(request, params.date),
    },
  },
})
