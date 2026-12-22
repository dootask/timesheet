import { createFileRoute } from '@tanstack/react-router'
import { handleSubmitTimesheet } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/submit')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleSubmitTimesheet(request),
    },
  },
})
