import { describe, test, expect } from 'bun:test'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * v1.310.0 — prijava z Google (OAuth2 authorization code + OIDC userinfo).
 *
 * Varovalni pin-i (vir: lastnikova zahteva 2026-11-28; arhitektura custom
 * auth — brez next-auth):
 *  A. tri poti obstajajo in delujejo po načrtu (init/callback/pending + POST);
 *  B. MFA politika se NE slabša (TOTP obvezen, enrollment-only kot pri PIN);
 *  C. CSRF state: naključen, httpOnly, timing-safe, enkratna poraba;
 *  D. secreti SOLO iz env (GOCSPX = Google client secret prefiks — odsoten
 *     v src/), email_verified obvezen, active-only;
 *  E. login stran: gumb tipa=button (ne submit), obravnava /?auth=google_*,
 *     IN brez novega i18n ključa (val4347+ bi sprožil165 pinov).
 */

const ROOT = join(import.meta.dir, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8')

const GOOGLE_ROUTE = 'src/app/api/auth/google/route.ts'
const GOOGLE_CB = 'src/app/api/auth/google/callback/route.ts'
const GOOGLE_PENDING = 'src/app/api/auth/google/pending/route.ts'
const LOGIN_PAGE = 'src/app/page.tsx'

describe('A. Google poti obstajajo', () => {
  test('init + POST (route.ts), callback, pending — vse tri datoteke', () => {
    for (const f of [GOOGLE_ROUTE, GOOGLE_CB, GOOGLE_PENDING]) {
      expect(existsSync(join(ROOT, f))).toBe(true)
      expect(read(f).length).toBeGreaterThan(500)
    }
  })

  test('init: state = randomBytes(32), httpOnly piškotek, prompt=select_account', () => {
    const src = read(GOOGLE_ROUTE)
    expect(src).toContain('randomBytes(32)')
    expect(src).toContain('httpOnly: true')
    expect(src).toContain("url.searchParams.set('prompt', 'select_account')")
    expect(src).toContain('accounts.google.com/o/oauth2/v2/auth')
    // rate limit IP — ista dimenzija disciplina kot login pot
    expect(src).toContain('rateLimitSharedAsync(`google:${ip}`')
    // origin ZAHTEVKA (Host/x-forwarded-*) — nextUrl.origin je lokalno
    //0.0.0.0:3000 → Google zavrne (»Access blocked … invalid_request«)
    expect(src).toContain('function requestOrigin(')
    expect(src).toContain('const origin = requestOrigin(req)')
  })

  test('callback: token endpoint + userinfo + redirect_uri iz origin-a', () => {
    const src = read(GOOGLE_CB)
    expect(src).toContain('https://oauth2.googleapis.com/token')
    expect(src).toContain('https://openidconnect.googleapis.com/v1/userinfo')
    expect(src).toContain('redirect_uri')
    expect(src).toContain('${origin}/api/auth/google/callback')
    // callback gradi origin iz zahtevka (enako kot init) — ne iz nextUrl.origin
    expect(src).toContain('function requestOrigin(')
    expect(src).toContain('const origin = requestOrigin(req)')
  })
})

describe('B. MFA politika se NE slabša (zrcali login pot, v1.94 #31)', () => {
  test('callback veje: mfaEnabled → pending (TOTP); enforcement → enrollment-only; sicer polna seja', () => {
    const src = read(GOOGLE_CB)
    expect(src).toContain('employee.mfaEnabled && employee.mfaSecret')
    expect(src).toContain('roleRequiresMfa(employee.role)')
    expect(src).toContain('mfaEnforcementActive()')
    expect(src).toContain('/?auth=google_mfa')
    expect(src).toContain('/?auth=google_enroll')
    expect(src).toContain('/?auth=google_ok')
    expect(src).toContain('setSessionCookie(res, req, token, 12)')
  })

  test('POST (TOTP korak): sveža politika iz DB, atomarni claim, sessionVersion guard', () => {
    const src = read(GOOGLE_ROUTE)
    // politika se preverja ob vsakem klicu — pending žeton NI dovoljenje
    expect(src).toContain('payload.sv !== employee.sessionVersion')
    // RFC 6238 §5.2 replay + recovery CAS — enako kot login
    expect(src).toContain('claimTotpCounter')
    expect(src).toContain('consumeRecoveryCodeAtomic')
    expect(src).toContain('mfaAttemptRateLimited')
    // MFA poskus →401 z mfaRequired zastavico (UI ostane v formi)
    expect(src).toContain('mfaRequired: true')
  })

  test('pending: enrollment-only žeton (mfaEnrollOnly +1 h) + politika sveža + enkratna poraba', () => {
    const src = read(GOOGLE_PENDING)
    expect(src).toContain('mfaEnrollOnly: true')
    expect(src).toContain('MFA_ENROLLMENT_ONLY_HOURS')
    expect(src).toContain('mfaEnforcementActive() && mfaMandatory')
    expect(src).toContain("res.cookies.set({ name: PENDING_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })")
  })
})

describe('C. CSRF state', () => {
  test('callback: timing-safe primerjava + enkratna poraba (state piškotek počiščen)', () => {
    const src = read(GOOGLE_CB)
    expect(src).toContain('timingSafeEqualStr(state, cookieState)')
    expect(src).toContain('state.length === cookieState.length')
    // počiščenje v FAILED poti in v vsaki uspešni veji
    expect(src).toContain("res.cookies.set({ name: STATE_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })")
  })
})

describe('D. Secreti in identiteta', () => {
  test('client_secret IZKLJUČNO iz env — nobenega literalnega Google secreta v src/', () => {
    const walk = (dir: string): string[] => {
      const out: string[] = []
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) out.push(...walk(p))
        else if (/\.(ts|tsx|js|jsx)$/.test(name)) out.push(p)
      }
      return out
    }
    for (const f of walk(join(ROOT, 'src'))) {
      const text = readFileSync(f, 'utf-8')
      expect(text).not.toContain('GOCSPX') // Google client secret prefiks
      expect(text).not.toContain('831336859645-') // Google client ID (project)
    }
    // callback bere env — ne argumentov ne modulov
    expect(read(GOOGLE_CB)).toContain('process.env.GOOGLE_OAUTH_CLIENT_SECRET')
    expect(read(GOOGLE_ROUTE)).toContain('process.env.GOOGLE_OAUTH_CLIENT_SECRET')
  })

  test('email_verified mora biti true; iskanje SAMO med active; audit LOGIN_GOOGLE_*', () => {
    const src = read(GOOGLE_CB)
    expect(src).toContain("profile.email_verified !== true")
    expect(src).toContain("employee.status !== 'active'")
    expect(src).toContain("'LOGIN_GOOGLE_FAILED'")
    expect(src).toContain("'LOGIN_GOOGLE_SUCCESS'")
    expect(read(GOOGLE_ROUTE)).toContain("'LOGIN_GOOGLE_SUCCESS'")
  })
})

describe('E. Login stran', () => {
  test('gumb: type=button (ne submit), klik → /api/auth/google, SVG logotip', () => {
    const page = read(LOGIN_PAGE)
    expect(page).toContain("onClick={googleLogin}")
    expect(page).toContain("window.location.href = '/api/auth/google'")
    expect(page).toContain('type="button"')
    expect(page).toContain('viewBox="0 0 24 24"')
    // besedilo = obstoječi ključ + blagovna znamka (BREZ novega ključa)
    expect(page).toContain("{t('login.submit')} z Google")
  })

  test('gumb skrit, če OAuth ni konfiguriran (kot demoOpen — privzeto false + status endpoint)', () => {
    expect(existsSync(join(ROOT, 'src/app/api/auth/google/status/route.ts'))).toBe(true)
    const page = read(LOGIN_PAGE)
    expect(page).toContain('const [googleConfigured, setGoogleConfigured] = useState(false)')
    expect(page).toContain("fetch('/api/auth/google/status')")
    expect(page).toContain('googleConfigured && (')
    // enroll korak pred QR zahteva PIN (pinStepUpOk) — Google prvi faktor, PIN drugi
    expect(page).toContain('submitGoogleEnroll')
    expect(page).toContain('startEnrollment(String(enrollToken), googleEnrollPin)')
  })

  test('povratni parametri /?auth=google_* so obravnavani in spravljeni iz URL-ja', () => {
    const page = read(LOGIN_PAGE)
    expect(page).toContain("get('auth')")
    expect(page).toContain("replaceState({}, '', window.location.pathname)")
    for (const a of ['google_failed', 'google_mfa', 'google_enroll', 'google_ok']) {
      expect(page).toContain(a)
    }
    // google_ok most: /api/auth/me (cookie seja) → ro_user → landing po vlogi
    expect(page).toContain("fetch('/api/auth/me')")
    expect(page).toContain('landingTab')
  })

  test('BREZ novega i18n ključa (val4347+ bi sprožil165 pinov) — login.google ne obstaja', () => {
    const sl = read('src/lib/i18n/sl.ts')
    const hr = read('src/lib/i18n/hr.ts')
    expect(sl).not.toContain("'login.google")
    expect(hr).not.toContain("'login.google")
    // Google TOTP korak uporablja obstoječe ključe
    const page = read(LOGIN_PAGE)
    expect(page).toContain("{t('login.mfaCodeLabel')}")
    expect(page).toContain("{t('login.mfaHint')}")
  })

  test('google uspeh NE piše žetona v localStorage (httpOnly piškotek; ro_user = prikaz)', () => {
    const page = read(LOGIN_PAGE)
    // obstojeći pin v219 že prepoveduje setItem('ro_token') — tu dodatno
    // vežemo google tok na removeItem (nikoli set) + /me most
    expect(page).toContain("localStorage.removeItem('ro_token')")
    expect(page).not.toMatch(/google[\s\S]{0,400}setItem\('ro_token'/)
  })
})