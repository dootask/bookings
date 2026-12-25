import crypto from 'node:crypto'

export interface DownloadTokenEntry {
  kind: 'xlsx' | 'csv'
  xlsxBuffer?: Buffer
  csvContent?: string
  filename: string
  expiresAt: number
}

const DOWNLOAD_TOKENS_KEY = Symbol.for('bookings.download-tokens')

function tokenStore(): Map<string, DownloadTokenEntry> {
  const g = globalThis as unknown as Record<
    symbol,
    Map<string, DownloadTokenEntry> | undefined
  >
  return (g[DOWNLOAD_TOKENS_KEY] ??= new Map())
}

function sweepExpired(store: Map<string, DownloadTokenEntry>): void {
  const now = Date.now()
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) store.delete(k)
  }
}

export function createShortXlsxDownloadToken(
  xlsxBuffer: Buffer,
  filename: string,
  ttlMs = 60_000,
): string {
  const store = tokenStore()
  sweepExpired(store)
  const token = crypto.randomBytes(18).toString('base64url')
  store.set(token, {
    kind: 'xlsx',
    xlsxBuffer,
    filename,
    expiresAt: Date.now() + ttlMs,
  })
  return token
}

export function createShortCsvDownloadToken(
  csvContent: string,
  filename: string,
  ttlMs = 60_000,
): string {
  const store = tokenStore()
  sweepExpired(store)
  const token = crypto.randomBytes(18).toString('base64url')
  store.set(token, {
    kind: 'csv',
    csvContent,
    filename,
    expiresAt: Date.now() + ttlMs,
  })
  return token
}

export function resolveShortDownloadToken(
  token: string,
): DownloadTokenEntry | null {
  const store = tokenStore()
  const entry = store.get(token)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    store.delete(token)
    return null
  }
  return entry
}
