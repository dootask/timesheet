import { createFileRoute } from '@tanstack/react-router'
import { handleWithdrawTimesheet } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/timesheet/withdraw')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleWithdrawTimesheet(request),
    },
  },
})
