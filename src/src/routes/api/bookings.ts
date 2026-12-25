import { createFileRoute } from '@tanstack/react-router'
import { handleListBookings } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListBookings(request),
    },
  },
})
