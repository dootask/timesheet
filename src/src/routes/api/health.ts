import { createFileRoute } from '@tanstack/react-router'
import { handleHealth } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: () => handleHealth(),
    },
  },
})
