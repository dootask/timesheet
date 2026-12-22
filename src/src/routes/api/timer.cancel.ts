import { createFileRoute } from '@tanstack/react-router'
import { handleCancelTimer } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timer/cancel')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleCancelTimer(request),
    },
  },
})
