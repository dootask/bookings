import { createFileRoute } from '@tanstack/react-router'
import { handleScanRemindersNow } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/reminders/scan')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handleScanRemindersNow(request),
    },
  },
})
