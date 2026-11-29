import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { createToken, setSessionCookie, timingSafeEqualStr } from '@/lib/auth'
import { roleToUI } from '@/lib/map'
import { rateLimitSharedAsync } from '@/lib/rate-limit'
import { roleRequiresMfa, mfaEnforcementActive } from '@/lib/mfa'
import { writeAudit } from '@/lib/audit-chain'

/**
 * Google OAuth callback — v1.310.0 (glej ../route.ts za arhitekturo in
 * politiko MFA; ta datoteka je SAMO zamenjava kode + razvejanje).
 *
 * Veje (politika zrcali /api/auth/login, v1.94 #31):
 *  1. neznan/deaktiviran e-poštni naslov → /?auth=google_failed (+audit)
 *  2. račun z mfaEnabled → pending piškotek (10 min) → /?auth=google_mfa
 *     (stran prikaže TOTP korak; POST /api/auth/google)
 *  3. privilegiran brez MFA + enforcement → pending → /?auth=google_enroll
 *     (stran prek GET /api/auth/google/pending dobi enrollment-only žeton)
 *  4. ostali → polna seja (Set-Cookie) → /?auth=google_ok
 *
 * Vsi neuspehi → enoten /?auth=google_failed (brez razlikovanja vzroka —
 * napake bi razkrile, kateri e-poštni naslovi so v bazi).
 */

const STATE_COOKIE = 'ro_gstate'
const PENDING_COOKIE = 'ro_gpending'
const STATE_TTL_S = 600
const PENDING_TTL_H = 0.16

function ipOf(req: NextRequest): string {
  const vff = req.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  if (vff) return vff
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
}

/** Enaka logika kot requestOrigin v ../route.ts — glej komentar tam (0.0.0.0 past). */
function requestOrigin(req: NextRequest): string {
  const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const fwdHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const host = fwdHost || req.headers.get('host')
  if (host && !host.startsWith('0.0.0.0')) {
    const proto = fwdProto || (/^(localhost|127\.|\[::1\])/.test(host) ? 'http' : 'https')
    return `${proto}://${host}`
  }
  return req.nextUrl.origin
}

function failedRedirect(req: NextRequest): NextResponse {
  const res = NextResponse.redirect(new URL('/?auth=google_failed', requestOrigin(req)), 302)
  // enkratna poraba: state in pending piškotka vedno počistimo
  res.cookies.set({ name: STATE_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
  res.cookies.set({ name: PENDING_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
  return res
}

export async function GET(req: NextRequest) {
  const ip = ipOf(req)
  const rl = await rateLimitSharedAsync(`google-cb:${ip}`, 10, 60_000)
  if (!rl.allowed) return failedRedirect(req)

  const state = req.nextUrl.searchParams.get('state') || ''
  const code = req.nextUrl.searchParams.get('code') || ''
  const cookieState = req.cookies.get(STATE_COOKIE)?.value || ''
  // state: enkratna poraba + timing-safe (anti-CSRF; dolžina prvi, da
  // timingSafeEqualStr (fiksna dolžina) ne eksplodira na različnih dolžinah)
  const stateOk =
    state.length > 0 &&
    state.length === cookieState.length &&
    timingSafeEqualStr(state, cookieState)
  if (!stateOk || !code) {
    await writeAudit(db, {
      userId: 'anonymous', action: 'LOGIN_GOOGLE_FAILED', entityType: 'Employee', entityId: 'google-callback',
      details: 'Google callback zavrnjen (neveljaven state ali manjkajoča koda).', ipAddress: ip,
    }).catch(() => {})
    return failedRedirect(req)
  }

  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET
  const origin = requestOrigin(req)
  if (!clientId || !clientSecret) return failedRedirect(req)

  try {
    // 1) zamenjava kode za access_token (token endpoint — TLS + client_secret)
    const tokRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: `${origin}/api/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
      cache: 'no-store',
    })
    if (!tokRes.ok) {
      await writeAudit(db, {
        userId: 'anonymous', action: 'LOGIN_GOOGLE_FAILED', entityType: 'Employee', entityId: 'google-callback',
        details: `Zamenjava kode pri Googleu ni uspela (HTTP ${tokRes.status}).`, ipAddress: ip,
      }).catch(() => {})
      return failedRedirect(req)
    }
    const tok = (await tokRes.json()) as { access_token?: string }
    if (!tok.access_token) return failedRedirect(req)

    // 2) userinfo (OpenID Connect) — namesto JWT podpisovanja: odgovor pride
    // neposredno z Googlovega HTTPS končišča, zato podpis ni potreben.
    const uiRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tok.access_token}` },
      cache: 'no-store',
    })
    if (!uiRes.ok) return failedRedirect(req)
    const profile = (await uiRes.json()) as {
      sub?: string
      email?: string
      email_verified?: boolean
      name?: string
    }
    // email_verified=true je POGOJ: nepreverjen naslov ne sme biti prvi faktor.
    if (!profile.email || profile.email_verified !== true) {
      await writeAudit(db, {
        userId: 'anonymous', action: 'LOGIN_GOOGLE_FAILED', entityType: 'Employee', entityId: 'google-callback',
        details: 'Google račun brez preverjenega e-poštnega naslova.', ipAddress: ip,
      }).catch(() => {})
      return failedRedirect(req)
    }

    // 3) iskanje zaposlenega — najprej točno, nato lowercase (Google pošilja
    // lowercase, baza pa je lahko zgodovinsko mešana; unique index je case-sensitive).
    const raw = String(profile.email).trim()
    let employee = await db.employee.findUnique({
      where: { email: raw },
      select: googleEmployeeSelect,
    })
    if (!employee && raw !== raw.toLowerCase()) {
      employee = await db.employee.findUnique({
        where: { email: raw.toLowerCase() },
        select: googleEmployeeSelect,
      })
    }
    if (!employee || employee.status !== 'active') {
      await writeAudit(db, {
        userId: 'anonymous', action: 'LOGIN_GOOGLE_FAILED', entityType: 'Employee', entityId: raw,
        details: `Google prijava zavrnjena (neznan/deaktiviran račun: ${raw}).`, ipAddress: ip,
      }).catch(() => {})
      return failedRedirect(req)
    }

    const base = {
      sub: employee.id,
      name: employee.name,
      role: roleToUI(employee.role),
      loc: employee.locationId,
      sv: employee.sessionVersion,
    }

    // 4a) MFA vklopljena → pending (identiteta10 min) → TOTP korak na strani
    if (employee.mfaEnabled && employee.mfaSecret) {
      const pending = createToken(base, PENDING_TTL_H)
      const res = NextResponse.redirect(new URL('/?auth=google_mfa', origin), 302)
      res.cookies.set({
        name: PENDING_COOKIE,
        value: pending,
        httpOnly: true,
        sameSite: 'lax',
        secure: origin.startsWith('https'),
        path: '/api/auth/google',
        maxAge: STATE_TTL_S,
      })
      res.cookies.set({ name: STATE_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
      await writeAudit(db, {
        userId: employee.id, action: 'LOGIN_GOOGLE_MFA_REQUIRED', entityType: 'Employee', entityId: employee.id,
        details: 'Google prijava — račun zahteva drugo stopnjo (TOTP).', ipAddress: ip, locationId: employee.locationId,
      }).catch(() => {})
      return res
    }

    const mfaMandatory = roleRequiresMfa(employee.role) && !employee.mfaEnabled
    // 4b) privilegiran brez MFA + enforcement → enrollment-only (1 h) —
    // stran prek GET /api/auth/google/pending prebere žeton iz pending piškotka.
    if (mfaEnforcementActive() && mfaMandatory) {
      const pending = createToken(base, PENDING_TTL_H)
      const res = NextResponse.redirect(new URL('/?auth=google_enroll', origin), 302)
      res.cookies.set({
        name: PENDING_COOKIE,
        value: pending,
        httpOnly: true,
        sameSite: 'lax',
        secure: origin.startsWith('https'),
        path: '/api/auth/google',
        maxAge: STATE_TTL_S,
      })
      res.cookies.set({ name: STATE_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
      await writeAudit(db, {
        userId: employee.id, action: 'LOGIN_GOOGLE_MFA_ENROLLMENT_REQUIRED', entityType: 'Employee', entityId: employee.id,
        details: 'Google prijava uspešna, vloga zahteva MFA — čaka enrollment-only seja.', ipAddress: ip, locationId: employee.locationId,
      }).catch(() => {})
      return res
    }

    // 4c) polna seja (Google nadomesti PIN; MFA politika je izpolnjena zgoraj
    // ali je za to vlogo ni — enako kot PIN pot brez vklopljene MFA).
    const token = createToken(base, 12)
    await writeAudit(db, {
      userId: employee.id, action: 'LOGIN_GOOGLE_SUCCESS', entityType: 'Employee', entityId: employee.id,
      details: 'Prijava uspešna (Google).', ipAddress: ip, locationId: employee.locationId,
    }).catch(() => {})
    const res = NextResponse.redirect(new URL('/?auth=google_ok', origin), 302)
    setSessionCookie(res, req, token, 12)
    res.cookies.set({ name: STATE_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
    return res
  } catch {
    await writeAudit(db, {
      userId: 'anonymous', action: 'LOGIN_GOOGLE_FAILED', entityType: 'Employee', entityId: 'google-callback',
      details: 'Google callback napaka (omrežje ali nepričakovan odziv).', ipAddress: ip,
    }).catch(() => {})
    return failedRedirect(req)
  }
}

/** Eksplicitni select — enaka v1.94 disciplina kot login pot (brez skalarnih novih stolpcev). */
const googleEmployeeSelect = {
  id: true, name: true, email: true, role: true, status: true, locationId: true,
  sessionVersion: true, permissionOverrides: true, mfaSecret: true, mfaEnabled: true,
} as const