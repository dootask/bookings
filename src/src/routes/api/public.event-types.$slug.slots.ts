import { createFileRoute } from '@tanstack/react-router'
import { handlePublicGetSlots } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/public/event-types/$slug/slots')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { slug: string }
      }) => handlePublicGetSlots(request, params.slug),
    },
  },
})
