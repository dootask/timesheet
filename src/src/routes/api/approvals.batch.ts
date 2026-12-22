import { createFileRoute } from '@tanstack/react-router'
import { handleBatchApprovals } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/approvals/batch')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleBatchApprovals(request),
    },
  },
})
