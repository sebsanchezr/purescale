/**
 * /trial application intake.
 *
 * Every application is forwarded into August OS (owns the funnel_applications
 * table and the agency_ads_review workflow, see AUGUST_OS_V4_1_MASTER.md wave 6)
 * so a human reviews qualified applications before the call is booked. The
 * forward is awaited so the serverless function cannot stop before the OS
 * request finishes. If the OS is down, unreachable, or the shared secret is
 * not set yet, the applicant still gets a success response and the submission
 * still lands in the logs. Losing a lead to a webhook outage is worse than
 * double-handling one that arrives twice.
 */

import { NextRequest, NextResponse } from 'next/server'
import { sendCapiEvent } from '@/lib/meta-capi'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { isQualifiedSpend } from '@/lib/trial-qualification'

const OS_WEBHOOK_URL = 'https://augustmarketing.vercel.app/api/webhooks/funnel-application'

interface TrialApplyBody {
  name?: string
  email?: string
  company?: string
  vertical?: string
  website?: string
  monthlySpend?: string
  revenue?: string
  problem?: string
  qualified?: boolean
  eventId?: string
  fbp?: string
  fbc?: string
  utm_source?: string
  utm_campaign?: string
  utm_content?: string
}

async function notifyOs(payload: Record<string, unknown>): Promise<void> {
  const secret = process.env.FUNNEL_WEBHOOK_SECRET
  if (!secret) {
    // Deliberately still send. The OS webhook accepts unauthenticated posts
    // while its own secret is unset, so posting anyway means a real applicant
    // lands in the pipeline today. Refusing to send lost the lead entirely and
    // left it in a log nobody reads.
    console.warn('[trial-apply] FUNNEL_WEBHOOK_SECRET not set, posting to OS unsigned')
  }
  try {
    const res = await fetch(OS_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { 'x-funnel-secret': secret } : {}),
      },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      console.error('[trial-apply] OS webhook rejected', res.status, await res.text().catch(() => ''))
    }
  } catch (err) {
    console.error('[trial-apply] OS webhook unreachable', err)
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as TrialApplyBody
    const {
      name,
      email,
      company,
      vertical,
      website,
      monthlySpend,
      revenue,
      problem,
      qualified,
      eventId,
      fbp,
      fbc,
    } = body

    if (!name || !email || !company) {
      return NextResponse.json(
        { success: false, error: 'Name, email and company are required' },
        { status: 400 }
      )
    }

    // The browser sends `qualified`, but the floor is a commercial rule, not a
    // client-side opinion. Recompute it here from the bracket.
    const qualifiedSpend = isQualifiedSpend(monthlySpend)

    console.log('[trial-apply] submission received', {
      timestamp: new Date().toISOString(),
      name,
      email,
      company,
      vertical,
      website,
      monthlySpend,
      revenue,
      problem,
      qualified: qualifiedSpend,
      qualified_claimed_by_client: !!qualified,
    })

    const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    const userAgent = request.headers.get('user-agent') ?? undefined

    // Lead event only fires for applications that clear the $25k/month floor.
    // Firing it for every submission would tell Meta's optimiser that
    // under-floor traffic is what a "qualified" lead looks like.
    if (qualifiedSpend) {
      const id = eventId ?? `trial_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      void sendCapiEvent({
        eventName: 'Lead',
        eventId: id,
        eventSourceUrl: `${process.env.NEXT_PUBLIC_SITE_URL ?? 'https://purescale.co'}/trial/apply`,
        userData: { email, firstName: name, fbp, fbc, clientIp, userAgent },
        customData: { content_name: '14-Day Creative Trial', monthly_spend: monthlySpend },
      })
    }

    await notifyOs({
      source: 'purescale_trial',
      name,
      email,
      company,
      vertical,
      website,
      // Field name must match what the OS webhook reads. It was
      // `monthly_meta_spend` here and `monthly_spend_bracket` there, so every
      // application arrived with no bracket, scored zero and was filed
      // unqualified. Found by posting a real application end to end.
      monthly_spend_bracket: monthlySpend,
      revenue_bracket: revenue,
      // The OS webhook stores free text as `notes`; sending it as
      // `biggest_problem` meant the one thing the applicant wrote in their own
      // words was dropped on the floor.
      notes: problem,
      biggest_problem: problem,
      utm_campaign: body.utm_campaign,
      utm_content: body.utm_content,
      qualified: qualifiedSpend,
      submitted_at: new Date().toISOString(),
    })

    return NextResponse.json(
      { success: true, qualified: qualifiedSpend },
      { status: 200 }
    )
  } catch (error) {
    console.error('[trial-apply] submission error', error)
    return NextResponse.json(
      { success: false, error: 'Failed to submit application' },
      { status: 500 }
    )
  }
}
