import { createFileRoute } from '@tanstack/react-router'
import { handleListBudgets } from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/budgets')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListBudgets(request),
    },
  },
})
