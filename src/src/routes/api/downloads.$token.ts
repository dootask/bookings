import { createFileRoute } from '@tanstack/react-router'
import { handleDownloadByToken } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/downloads/$token')({
  server: {
    handlers: {
      GET: ({ params }: { params: { token: string } }) =>
        handleDownloadByToken(params.token),
    },
  },
})
