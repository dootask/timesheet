import { createFileRoute } from '@tanstack/react-router'
import { handleListProjectTasks } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/projects/$projectId/tasks')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { projectId: string }
      }) => handleListProjectTasks(request, params.projectId),
    },
  },
})
