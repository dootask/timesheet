import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteRow } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/rows')({
  server: {
    handlers: {
      DELETE: ({ request }: { request: Request }) => handleDeleteRow(request),
    },
  },
})
