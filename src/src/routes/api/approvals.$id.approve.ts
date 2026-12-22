import { createFileRoute } from '@tanstack/react-router'
import { handleReviewApproval } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/approvals/$id/approve')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleReviewApproval(request, params.id, 'approve'),
    },
  },
})
