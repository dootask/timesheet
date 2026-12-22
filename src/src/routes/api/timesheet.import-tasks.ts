import { createFileRoute } from '@tanstack/react-router'
import { handleImportTasks } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/import-tasks')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleImportTasks(request),
    },
  },
})
