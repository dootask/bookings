import { createFileRoute } from '@tanstack/react-router'
import { handleExportBookings } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings/export')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handleExportBookings(request),
    },
  },
})
