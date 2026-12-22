import { createFileRoute } from '@tanstack/react-router'
import {
  handleDeleteBudget,
  handleUpsertBudget,
} from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/budgets/$projectId')({
  server: {
    handlers: {
      PUT: ({
        request,
        params,
      }: {
        request: Request
        params: { projectId: string }
      }) => handleUpsertBudget(request, params.projectId),
      DELETE: ({
        request,
        params,
      }: {
        request: Request
        params: { projectId: string }
      }) => handleDeleteBudget(request, params.projectId),
    },
  },
})
