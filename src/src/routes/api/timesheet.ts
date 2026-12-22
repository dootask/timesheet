import { createFileRoute } from '@tanstack/react-router'
import { handleGetTimesheet } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleGetTimesheet(request),
    },
  },
})
