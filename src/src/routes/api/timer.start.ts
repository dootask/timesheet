import { createFileRoute } from '@tanstack/react-router'
import { handleStartTimer } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timer/start')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleStartTimer(request),
    },
  },
})
