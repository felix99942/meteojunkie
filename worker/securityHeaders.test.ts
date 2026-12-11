import { describe, expect, it } from 'vitest'
import { withSecurityHeaders } from './securityHeaders'

describe('withSecurityHeaders', () => {
  it('setzt die Header, behält Status, Body und eigene Header', async () => {
    const res = withSecurityHeaders(new Response('hallo', { status: 404, headers: { 'cache-control': 'no-store' } }))
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('hallo')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
  })
  it('überschreibt keine vorhandenen Werte', () => {
    const res = withSecurityHeaders(new Response(null, { headers: { 'x-frame-options': 'SAMEORIGIN' } }))
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
  })
  it('kommt mit unveränderlichen Headern zurecht (Antwort aus dem Cache)', () => {
    const frozen = Response.redirect('https://example.com/', 302)
    const res = withSecurityHeaders(frozen)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://example.com/')
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  })
})
