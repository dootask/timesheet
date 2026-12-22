import { createFileRoute } from '@tanstack/react-router'
import { handleCopyPreviousWeek } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/copy-previous')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleCopyPreviousWeek(request),
    },
  },
})
