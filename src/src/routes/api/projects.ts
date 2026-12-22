import { createFileRoute } from '@tanstack/react-router'
import { handleListProjects } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/projects')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListProjects(request),
    },
  },
})
