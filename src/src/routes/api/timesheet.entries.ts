import { createFileRoute } from '@tanstack/react-router'
import { handleUpsertEntry } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/entries')({
  server: {
    handlers: {
      PUT: ({ request }: { request: Request }) => handleUpsertEntry(request),
    },
  },
})
