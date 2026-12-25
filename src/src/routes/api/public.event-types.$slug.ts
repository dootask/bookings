import { createFileRoute } from '@tanstack/react-router'
import { handlePublicGetEventType } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/public/event-types/$slug')({
  server: {
    handlers: {
      GET: ({ params }: { params: { slug: string } }) =>
        handlePublicGetEventType(params.slug),
    },
  },
})
