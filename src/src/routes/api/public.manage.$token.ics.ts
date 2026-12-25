import { createFileRoute } from '@tanstack/react-router'
import { handlePublicDownloadIcs } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/public/manage/$token/ics')({
  server: {
    handlers: {
      GET: ({ params }: { params: { token: string } }) =>
        handlePublicDownloadIcs(params.token),
    },
  },
})
