import { createFileRoute } from '@tanstack/react-router'
import { handlePublicCreateBooking } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/public/bookings')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handlePublicCreateBooking(request),
    },
  },
})
