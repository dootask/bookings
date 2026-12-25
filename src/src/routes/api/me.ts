import { createFileRoute } from '@tanstack/react-router'
import { handleGetMe } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/me')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleGetMe(request),
    },
  },
})
