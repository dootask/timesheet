import { createFileRoute } from '@tanstack/react-router'
import { handleShortDownload } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/downloads/$token')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { token: string }
      }) => handleShortDownload(request, params.token),
    },
  },
})
