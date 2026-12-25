import { createFileRoute } from '@tanstack/react-router'
import {
  handleCreateEventType,
  handleListEventTypes,
} from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/event-types')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListEventTypes(request),
      POST: ({ request }: { request: Request }) =>
        handleCreateEventType(request),
    },
  },
})
