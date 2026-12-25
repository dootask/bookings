import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { DooTaskProvider, useDooTask } from '@/lib/dootask'
import { LocaleProvider } from '@/lib/i18n'
import { BookingsWorkbench } from '@/pages/BookingsWorkbench'
import { PublicBookingPage } from '@/pages/PublicBookingPage'
import { PublicManageBookingPage } from '@/pages/PublicManageBookingPage'
import '@/styles.css'

type ResolvedRoute =
  | { kind: 'workbench' }
  | { kind: 'public-booking'; slug: string }
  | { kind: 'public-manage'; token: string }

function resolveRoute(pathname: string): ResolvedRoute {
  const bookingMatch = pathname.match(/(?:^|\/apps\/bookings)\/b\/([^/?#]+)/)
  if (bookingMatch?.[1]) {
    return {
      kind: 'public-booking',
      slug: decodeURIComponent(bookingMatch[1]),
    }
  }
  const manageMatch = pathname.match(
    /(?:^|\/apps\/bookings)\/manage\/([^/?#]+)/,
  )
  if (manageMatch?.[1]) {
    return {
      kind: 'public-manage',
      token: decodeURIComponent(manageMatch[1]),
    }
  }
  return { kind: 'workbench' }
}

function AppToaster() {
  const { theme } = useDooTask()
  return (
    <Toaster
      position="bottom-center"
      theme={theme}
      richColors
      toastOptions={{
        style: {
          marginBottom: 'var(--safe-area-bottom)',
        },
      }}
    />
  )
}

function RootApp() {
  const route = resolveRoute(window.location.pathname)
  const isPublicPage = route.kind !== 'workbench'

  return (
    <LocaleProvider>
      <DooTaskProvider skipHost={isPublicPage}>
        {route.kind === 'public-booking' ? (
          <PublicBookingPage slug={route.slug} />
        ) : route.kind === 'public-manage' ? (
          <PublicManageBookingPage token={route.token} />
        ) : (
          <BookingsWorkbench />
        )}
        <AppToaster />
      </DooTaskProvider>
    </LocaleProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootApp />
  </StrictMode>,
)
