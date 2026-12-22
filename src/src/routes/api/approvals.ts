import { createFileRoute } from '@tanstack/react-router'
import { handleListApprovals } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/approvals')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListApprovals(request),
    },
  },
})
