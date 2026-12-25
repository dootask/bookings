import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteException } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/availability/exceptions/$id')({
  server: {
    handlers: {
      DELETE: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleDeleteException(request, params.id),
    },
  },
})
