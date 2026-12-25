import { createFileRoute } from '@tanstack/react-router'
import {
  handlePublicGetManage,
  handlePublicPatchManage,
} from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/public/manage/$token')({
  server: {
    handlers: {
      GET: ({ params }: { params: { token: string } }) =>
        handlePublicGetManage(params.token),
      PATCH: ({
        request,
        params,
      }: {
        request: Request
        params: { token: string }
      }) => handlePublicPatchManage(request, params.token),
    },
  },
})
