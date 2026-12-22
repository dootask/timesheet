import { createFileRoute } from '@tanstack/react-router'
import { handleGetProjectsReport } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/reports/projects')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        handleGetProjectsReport(request),
    },
  },
})
