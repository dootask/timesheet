import { createFileRoute } from '@tanstack/react-router'
import { handleGetWorkloadReport } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/reports/workload')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        handleGetWorkloadReport(request),
    },
  },
})
