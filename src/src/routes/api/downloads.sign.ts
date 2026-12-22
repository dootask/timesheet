import { createFileRoute } from '@tanstack/react-router'
import { handleSignDownload } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/downloads/sign')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleSignDownload(request),
    },
  },
})
