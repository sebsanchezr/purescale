import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/meta-capi', () => ({
  sendCapiEvent: vi.fn(),
}))

const resendSend = vi.fn()

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: resendSend }
  },
}))

const OS_WEBHOOK_URL = 'https://augustmarketing.vercel.app/api/webhooks/funnel-application'

const validBody = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  company: 'Analytical Engines',
  monthlySpend: 'under_25k',
}

function makeRequest(body: Record<string, unknown> = validBody) {
  return new NextRequest('http://localhost/api/trial-apply', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/trial-apply', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    resendSend.mockReset()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('waits for the OS webhook to finish before the handler resolves', async () => {
    let webhookFinished = false

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toBe(OS_WEBHOOK_URL)
      await new Promise((resolve) => setTimeout(resolve, 40))
      webhookFinished = true
      return new Response('ok', { status: 200 })
    }) as typeof fetch

    const { POST } = await import('./route')
    const response = await POST(makeRequest())

    expect(webhookFinished).toBe(true)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, qualified: false })
    expect(resendSend).not.toHaveBeenCalled()
  })

  it('does not send a fallback email when the OS webhook succeeds', async () => {
    globalThis.fetch = vi.fn(async () => new Response('ok', { status: 200 })) as typeof fetch

    const { POST } = await import('./route')
    const response = await POST(makeRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, qualified: false })
    expect(resendSend).not.toHaveBeenCalled()
  })

  it('keeps the visitor success response when the OS webhook returns non-2xx', async () => {
    globalThis.fetch = vi.fn(async () => new Response('nope', { status: 500 })) as typeof fetch

    const { POST } = await import('./route')
    const response = await POST(makeRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, qualified: false })
    // This repo has no RESEND key, so the Resend fallback is not wired.
    expect(resendSend).not.toHaveBeenCalled()
  })

  it('keeps the visitor success response when the OS webhook is unreachable', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('network down')
    }) as typeof fetch

    const { POST } = await import('./route')
    const response = await POST(makeRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, qualified: false })
    expect(resendSend).not.toHaveBeenCalled()
  })
})
