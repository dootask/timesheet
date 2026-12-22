import { createFileRoute } from '@tanstack/react-router'
import { handleGetTimer } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timer')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleGetTimer(request),
    },
  },
})
