import { useEffect, useState } from 'react'
import { Check, Code2, Copy, ExternalLink, Globe, X } from 'lucide-react'
import QRCode from 'qrcode'
import { AppSelect } from '#/components/AppSelect'
import { useBackLayer } from '#/lib/back-intercept'
import { copyToClipboard, showToast } from '#/lib/dootask'
import {
  buildEmbedIframeCode,
  buildPublicBookingUrl,
  type EmbedTheme,
} from '#/lib/embed'
import { useI18n } from '#/lib/i18n'
import { useAnimatedPresence } from '#/lib/use-animated-presence'
import type { EventType } from '#/lib/types'

interface ShareEmbedModalProps {
  open: boolean
  eventType: EventType | null
  onClose: () => void
}

export function ShareEmbedModal({
  open,
  eventType,
  onClose,
}: ShareEmbedModalProps) {
  const { t } = useI18n()
  const [hideHeader, setHideHeader] = useState(false)
  const [embedTheme, setEmbedTheme] = useState<EmbedTheme>('auto')
  const [embedLang, setEmbedLang] = useState<'zh' | 'en' | ''>('')
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [copiedKey, setCopiedKey] = useState<'link' | 'code' | null>(null)
  const [renderedEvent, setRenderedEvent] = useState<EventType | null>(
    eventType,
  )

  const { mounted, state: animState } = useAnimatedPresence(
    open && Boolean(eventType),
    180,
  )

  useEffect(() => {
    if (eventType) setRenderedEvent(eventType)
  }, [eventType])

  useBackLayer(open, onClose)

  const active = eventType ?? renderedEvent
  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://dootask.local'
  const publicUrl = active ? buildPublicBookingUrl(origin, active.slug) : ''
  const iframeCode = active
    ? buildEmbedIframeCode(origin, active.slug, {
        hideHeader,
        theme: embedTheme,
        lang: embedLang,
      })
    : ''

  useEffect(() => {
    if (!open || !publicUrl) {
      setQrDataUrl('')
      return
    }
    let cancelled = false
    QRCode.toDataURL(publicUrl, { width: 176, margin: 1 })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, publicUrl])

  if (!mounted || !active) return null

  const handleCopy = async (text: string, key: 'link' | 'code') => {
    const ok = await copyToClipboard(text)
    if (ok) {
      setCopiedKey(key)
      await showToast('success', t.copied)
      setTimeout(() => setCopiedKey(null), 1800)
    }
  }

  return (
    <div
      data-state={animState}
      className="bk-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{
        paddingTop: 'calc(16px + var(--overlay-top))',
        paddingBottom: 'calc(16px + var(--safe-area-bottom))',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-state={animState}
        className="bk-modal-panel w-full max-w-lg rounded-2xl bg-[var(--overlay)] shadow-[var(--overlay-shadow)] flex flex-col overflow-hidden"
        style={{
          maxHeight:
            'calc(100dvh - 2rem - var(--overlay-top) - var(--safe-area-bottom))',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--separator)]">
          <div className="flex items-center gap-2 min-w-0">
            <Globe className="w-4 h-4 text-[var(--primary-text)] shrink-0" />
            <h3 className="text-[15px] font-semibold truncate">
              {t.shareTitle}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--text-2)] bk-hover-fill"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* Public Link + QR */}
          <div className="space-y-2">
            <label className="text-xs font-medium text-[var(--text-2)]">
              {t.shareLinkLabel}
            </label>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={publicUrl}
                className="bk-input flex-1 text-xs font-mono"
              />
              <button
                type="button"
                onClick={() => handleCopy(publicUrl, 'link')}
                className="h-9 md:h-8 px-3 rounded-lg bg-[var(--brand)] text-white text-xs font-medium flex items-center gap-1.5 shrink-0 bk-hover-primary"
              >
                {copiedKey === 'link' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {t.copyLink}
              </button>
              <a
                href={publicUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-9 md:h-8 w-9 md:w-8 rounded-lg bg-[var(--fill-button)] text-[var(--text)] flex items-center justify-center shrink-0 bk-hover-fill"
                title="在新窗口打开公开预约页"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
            {qrDataUrl && (
              <div className="flex items-center gap-3.5 pt-1.5 p-3 rounded-xl bg-[var(--block-2)]">
                <img
                  src={qrDataUrl}
                  alt="Booking QR Code"
                  className="w-24 h-24 rounded-lg bg-white p-1.5 border border-[var(--separator)] shrink-0"
                />
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-semibold truncate">
                    {active.title}
                  </div>
                  <div className="text-xs text-[var(--text-2)]">
                    微信或手机浏览器扫码即可免登录预约（{active.durationMinutes}{' '}
                    {t.minutesUnit}）
                  </div>
                  <div className="text-[11px] text-[var(--text-3)] font-mono truncate">
                    /apps/bookings/b/{active.slug}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Iframe embed generator */}
          <div className="space-y-3 pt-3 border-t border-[var(--separator)]">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-2)]">
              <Code2 className="w-3.5 h-3.5 text-[var(--primary-text)]" />
              <span>{t.embedConfigLabel}</span>
            </div>

            <label className="flex items-center justify-between gap-2 text-sm cursor-pointer">
              <span>{t.embedHideHeader}</span>
              <button
                type="button"
                role="switch"
                aria-checked={hideHeader}
                onClick={() => setHideHeader((v) => !v)}
                className="bk-switch"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="text-xs text-[var(--text-2)] mb-1">
                  {t.embedThemeLabel}
                </div>
                <AppSelect
                  variant="field"
                  value={embedTheme}
                  onValueChange={(val) => setEmbedTheme(val as EmbedTheme)}
                  options={[
                    { value: 'auto', label: t.embedThemeAuto },
                    { value: 'light', label: t.embedThemeLight },
                    { value: 'dark', label: t.embedThemeDark },
                  ]}
                  aria-label={t.embedThemeLabel}
                />
              </div>
              <div>
                <div className="text-xs text-[var(--text-2)] mb-1">
                  {t.embedLangLabel}
                </div>
                <AppSelect
                  variant="field"
                  value={embedLang}
                  onValueChange={(val) =>
                    setEmbedLang(val as 'zh' | 'en' | '')
                  }
                  options={[
                    { value: '', label: t.embedLangAuto },
                    { value: 'zh', label: '中文 (zh)' },
                    { value: 'en', label: 'English (en)' },
                  ]}
                  aria-label={t.embedLangLabel}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--text-2)]">
                  {t.embedCodeLabel}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(iframeCode, 'code')}
                  className="text-xs text-[var(--primary-text)] font-medium flex items-center gap-1"
                >
                  {copiedKey === 'code' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {t.copyCode}
                </button>
              </div>
              <pre className="p-3 rounded-xl bg-[var(--block-2)] text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all text-[var(--text-2)]">
                {iframeCode}
              </pre>
              <p className="text-[11px] text-[var(--text-3)] leading-relaxed">
                嵌入页自动通过 postMessage 发送{' '}
                <code>dootask:bookings:resize</code>（高度同步）与{' '}
                <code>dootask:bookings:booked</code>（预约成功事件）。
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
