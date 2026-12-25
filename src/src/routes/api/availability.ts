import { createFileRoute } from '@tanstack/react-router'
import {
  handleGetAvailability,
  handleSaveAvailability,
} from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/availability')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        handleGetAvailability(request),
      PUT: ({ request }: { request: Request }) =>
        handleSaveAvailability(request),
    },
  },
})
