import { createFileRoute } from '@tanstack/react-router'
import {
  handleGetReminderSettings,
  handleSaveReminderSettings,
} from '#/lib/handlers/timesheet'

export const Route = createFileRoute('/api/settings/reminder')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        handleGetReminderSettings(request),
      PUT: ({ request }: { request: Request }) =>
        handleSaveReminderSettings(request),
    },
  },
})
