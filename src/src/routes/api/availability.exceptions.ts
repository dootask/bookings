import { createFileRoute } from '@tanstack/react-router'
import { handleUpsertException } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/availability/exceptions')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handleUpsertException(request),
    },
  },
})
