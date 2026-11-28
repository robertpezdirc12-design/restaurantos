import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { db } from '@/lib/db'
import { createToken, setSessionCookie, verifyToken, timingSafeEqualStr, type AuthPayload } from '@/lib/auth'
import { roleToUI } from '@/lib/map'
import { fail, ok } from '@/lib/api'
import { rateLimitSharedAsync } from '@/lib/rate-limit'
import { totpVerify } from '@/lib/mfa'
import { claimTotpCounter, consumeRecoveryCodeAtomic, mfaAttemptRateLimited } from '@/lib/mfa-stepup'
import { resolvePermissions } from '@/lib/permissions'
import { writeAudit } from '@/lib/audit-chain'

/**
 * Prijava z Google (OAuth2 authorization code + OpenID Connect userinfo) —
 * v1.310.0 (2026-11-28, lastnikova zahteva: »prijava z googlom« za
 * natakarje/lastnika/kuhinjo = VSE zaposlene).
 *
 * ARHITEKTURA (namerno brez next-auth — en provider, obstoječi custom auth):
 *  - GET  /api/auth/google          → država (state) + preusmeritev na Google
 *  - GET  /api/auth/google/callback → zamenjava kode, userinfo, iskanje
 *                                     zaposlenega po e-pošti, izdaja seje
 *  - POST /api/auth/google          → druga stopnja TOTP (pending piškotek)
 *  - GET  /api/auth/google/pending  → enrollment-only žeton (privilegirani
 *                                     račun brez MFA — v1.94 #31 politika)
 *
 * POLITIKA MFA SE NE SLABŠA (zrcali /api/auth/login pot, v1.94 #31):
 *  - račun z mfaEnabled → Google je PRVI faktor, TOTP še vedno OBVEZEN
 *    (pending piškotek10 min → POST z kodo);
 *  - privilegiran račun (owner/admin/manager/…) brez MFA + enforcement
 *    → enrollment-only žeton (1 h) kot pri PIN prijavi;
 *  - ostali (waiter/kitchen/bar/staff/…) → polna seja (Google nadomesti PIN).
 *
 * VARNOST:
 *  - state:32 B naključen, httpOnly piškotek, timing-safe primerjava,
 *    enkratna poraba (piškotek se počisti ob vsakem klicu callbacka);
 *  - client_secret SAMO iz env (GOOGLE_OAUTH_CLIENT_SECRET) — nikoli v kodi,
 *    logu ali odgovoru;
 *  - email_verified mora biti true (Google garantira preverjen naslov);
 *  - iskanje SAMO med status='active'; requireAuth to preverja pri vsakem
 *    klicu spet (sessionVersion bump prekliče sejo);
 *  - redirect_uri izvira iz zahtevka, Google pa ga PRIMERJA z registriranimi
 *    URI-ji (registracija = edina zaščita pred zamenjavo origin-a);
 *  - rate limit IP (10/min) na init + callback; MFA poskusov po računu
 *    (mfaAttemptRateLimited) enako kot pri PIN prijavi;
 *  - audit: LOGIN_GOOGLE_* dogodki (P0 disciplina iz login poti).
 *
 * ENV (Vercel, ne git): GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET
 * + v Google konzoli registriran redirect URI za ta origin.
 */

const STATE_COOKIE = 'ro_gstate'
const PENDING_COOKIE = 'ro_gpending'
const STATE_TTL_S = 600 //10 min — dovolj za prijavo pri Googleu, prekratko za zlorabo
const PENDING_TTL_H = 0.16 //≈10 min identiteta med korakoma

export function googleOAuthConfigured(): boolean {
  return Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET)
}

function ipOf(req: NextRequest): string {
  const vff = req.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  if (vff) return vff
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
}

/**
 * Origin zahteve za redirect_uri. `nextUrl.origin` lokalno (standalone)
 * vrne bind naslov (npr. `http://0.0.0.0:3000`) — Google takšnega URI-ja
 * zavrne (»Access blocked: Authorization Error … invalid_request«; politika
 * dovoljuje samo https ali localhost/127.0.0.1). Zato beremo glave:
 * `x-forwarded-*` (Vercel/proxy) ali `Host`; fallback = `nextUrl.origin`.
 */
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

/** Skupen odziv za vse neuspehe — enoten, brez razlikovanja vzroka (anti-enumeration). */
function failedRedirect(req: NextRequest): NextResponse {
  const res = NextResponse.redirect(new URL('/?auth=google_failed', requestOrigin(req)), 302)
  res.cookies.set({ name: STATE_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
  res.cookies.set({ name: PENDING_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
  return res
}

/** GET — začetek prijave: rate limit, state piškotek, preusmeritev na Google. */
export async function GET(req: NextRequest) {
  const ip = ipOf(req)
  const rl = await rateLimitSharedAsync(`google:${ip}`, 10, 60_000)
  if (!rl.allowed) return fail('Preveč zahtevkov. Poskusite čez minuto.', 429)

  if (!googleOAuthConfigured()) {
    // Ni konfigurano — gumb na prijavi je skrit (preveri GET /api/auth/google
    // preslikamo prek login strani), ta pot pa javi jasno napako namesto tihega zanka.
    return fail('Prijava z Google ni konfigurirana.', 503)
  }

  const origin = requestOrigin(req)
  const state = randomBytes(32).toString('hex')
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.searchParams.set('client_id', process.env.GOOGLE_OAUTH_CLIENT_ID as string)
  url.searchParams.set('redirect_uri', `${origin}/api/auth/google/callback`)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', 'openid email profile')
  url.searchParams.set('state', state)
  url.searchParams.set('access_type', 'online')
  // Vedno vprašaj za izbiro računa — službeni in zasebni Google račun se
  // ne smejo samodejno zliti v eno sejo (pogosta past pri lastnikih).
  url.searchParams.set('prompt', 'select_account')

  const res = NextResponse.redirect(url, 302)
  res.cookies.set({
    name: STATE_COOKIE,
    value: state,
    httpOnly: true,
    sameSite: 'lax',
    secure: origin.startsWith('https'),
    path: '/api/auth/google',
    maxAge: STATE_TTL_S,
  })
  return res
}

/**
 * POST — druga stopnja (TOTP ali recovery koda) za račun, ki ga je callback
 * pustil v pending stanju. Prebere ro_gpending piškotek, politiko MFA
 * preverja SVEŽO iz DB (nikoli iz žetona samega — enako kot requireAuth).
 */
export async function POST(req: NextRequest) {
  const pending = req.cookies.get(PENDING_COOKIE)?.value
  if (!pending) return fail('Prijava z Google se je iztekla. Poskusite znova.', 401)
  const payload: AuthPayload | null = verifyToken(pending)
  if (!payload || payload.sub === 'bootstrap') return fail('Prijava z Google se je iztekla. Poskusite znova.', 401)

  const employee = await db.employee.findUnique({
    where: { id: payload.sub },
    select: {
      id: true, name: true, email: true, role: true, status: true, locationId: true,
      sessionVersion: true, permissionOverrides: true, mfaSecret: true, mfaEnabled: true,
      mfaRecoveryCodes: true,
    },
  })
  if (!employee || employee.status !== 'active') return fail('Račun je deaktiviran.', 401)
  // Pending žeton je bil izdan PRED drugo stopnjo — svinjana (sprememba PIN-a,
  // deaktivacija, bump sessionVersion) ga razveljavi.
  if (payload.sv !== employee.sessionVersion) return fail('Prijava z Google se je iztekla. Poskusite znova.', 401)

  if (!employee.mfaEnabled || !employee.mfaSecret) {
    // Callback pošlje sem SAMO račune z vklopljeno MFA — če je stanje drugače
    // (npr. MFA med tem izklopljena), je varnejša smer nazaj na začetek.
    return fail('Druga stopnja ni več potrebna — prijavite se znova.', 409)
  }

  if (await mfaAttemptRateLimited(employee.id)) {
    await writeAudit(db, {
      userId: employee.id, action: 'MFA_RATE_LIMITED', entityType: 'Employee', entityId: employee.id,
      details: 'Presežen limit MFA poskusov (Google prijava).', ipAddress: ipOf(req), locationId: employee.locationId,
    }).catch(() => {})
    return fail('Preveč poskusov MFA kode. Poskusite znova čez nekaj minut.', 429)
  }

  const body = await req.json().catch(() => null)
  const mfaCode = String(body?.mfaCode || '').trim()
  const mfaRecovery = String(body?.mfaRecoveryCode || '').trim()
  let mfaOk = false
  let usedRecovery = false
  if (mfaCode) {
    // RFC 6238 §5.2 — enak kot login pot: atomarni claim koraka (replay → 0).
    const counter = totpVerify(employee.mfaSecret, mfaCode)
    mfaOk = counter !== null && (await claimTotpCounter(employee.id, counter))
  } else if (mfaRecovery) {
    const consumed = await consumeRecoveryCodeAtomic(employee.id, mfaRecovery)
    mfaOk = consumed.ok
    usedRecovery = consumed.ok
  }
  if (!mfaOk) {
    await writeAudit(db, {
      userId: employee.id, action: 'MFA_LOGIN_FAILED', entityType: 'Employee', entityId: employee.id,
      details: 'Napačna ali manjkajoča MFA koda pri Google prijavi (ali ponovno uporabljena koda).',
      ipAddress: ipOf(req), locationId: employee.locationId,
    }).catch(() => {})
    return NextResponse.json({ error: 'Zahtevana je druga stopnja prijave (MFA koda).', mfaRequired: true }, { status: 401 })
  }
  await writeAudit(db, {
    userId: employee.id, action: usedRecovery ? 'MFA_RECOVERY_USED' : 'MFA_LOGIN_SUCCESS', entityType: 'Employee', entityId: employee.id,
    details: 'MFA druga stopnja uspešna (Google prijava).', ipAddress: ipOf(req), locationId: employee.locationId,
  }).catch(() => {})

  const token = createToken({
    sub: employee.id,
    name: employee.name,
    role: roleToUI(employee.role),
    loc: employee.locationId,
    sv: employee.sessionVersion,
  })

  await writeAudit(db, {
    userId: employee.id, action: 'LOGIN_GOOGLE_SUCCESS', entityType: 'Employee', entityId: employee.id,
    details: 'Prijava uspešna (Google + MFA).', ipAddress: ipOf(req), locationId: employee.locationId,
  }).catch(() => {})

  const res = NextResponse.json({
    token,
    employee: {
      id: employee.id,
      name: employee.name,
      email: employee.email,
      role: roleToUI(employee.role),
      locationId: employee.locationId,
      permissions: resolvePermissions(employee.role, employee.permissionOverrides),
    },
    mfaMandatory: false,
  })
  setSessionCookie(res, req, token, 12)
  res.cookies.set({ name: PENDING_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
  return res
}