import { createFileRoute } from '@tanstack/react-router'
import {
  handleDeleteEventType,
  handleGetEventType,
  handleUpdateEventType,
} from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/event-types/$id')({
  server: {
    handlers: {
      GET: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleGetEventType(request, params.id),
      PATCH: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleUpdateEventType(request, params.id),
      DELETE: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleDeleteEventType(request, params.id),
    },
  },
})
