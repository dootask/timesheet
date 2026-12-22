import { createFileRoute } from '@tanstack/react-router'
import { handleStopTimer } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timer/stop')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleStopTimer(request),
    },
  },
})
