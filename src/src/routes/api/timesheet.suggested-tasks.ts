import { createFileRoute } from '@tanstack/react-router'
import { handleSuggestedTasks } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/suggested-tasks')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleSuggestedTasks(request),
    },
  },
})
