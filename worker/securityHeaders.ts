// Sicherheitsheader für JEDE Antwort des Workers (seit 2026-12-11, nach einer
// Sicherheitsdurchsicht): bis dahin setzte nur die Login-Seite X-Frame-Options.
//
// - HSTS: der Browser fragt die Domain nur noch per HTTPS an. Bewusst OHNE
//   includeSubDomains/preload — die Mail der Domain läuft über einen anderen
//   Anbieter, und eine künftige Subdomain soll nicht ungefragt mitgesperrt sein.
// - nosniff: Dateien werden nur nach ihrem angegebenen Typ gelesen; der Worker
//   setzt den Typ für R2-Dateien ohnehin selbst (siehe index.ts).
// - Einbetten in fremde Seiten verboten (Clickjacking), alt und neu.
// - Referrer: fremde Server sehen nur die Domain, nie Pfad und Abfrage.
// - Permissions-Policy: Kamera, Mikrofon, Ortung, Zahlung braucht die Seite nicht.
//
// Keine volle CSP: die Seite bindet viele fremde Datenquellen ein, eine zu enge
// Liste bräche still einzelne Bereiche — dafür eigener Anlauf mit Report-Only.

const SECURITY_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}

/**
 * Antwort mit den Sicherheitsheadern. Antworten aus Cache oder ASSETS haben
 * unveränderliche Header, deshalb wird bei Bedarf neu verpackt (der Body wird
 * nur durchgereicht, nicht kopiert). Vorhandene Werte bleiben stehen.
 */
export function withSecurityHeaders(res: Response): Response {
  if (res.status === 101) return res
  const missing = Object.entries(SECURITY_HEADERS).filter(([k]) => !res.headers.has(k))
  if (!missing.length) return res
  const out = new Response(res.body, res)
  for (const [k, v] of missing) out.headers.set(k, v)
  return out
}
