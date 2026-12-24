import { createFileRoute } from '@tanstack/react-router'
import {
  handleListCalendar,
  handleUpsertCalendar,
} from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/calendar')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListCalendar(request),
      PUT: ({ request }: { request: Request }) => handleUpsertCalendar(request),
    },
  },
})
