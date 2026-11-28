import { ok } from '@/lib/api'

/**
 * v1.310.0 — ali je prijava z Google KONFIGURIRANA (env na voljo).
 *
 * Login stran prebere to SAMO zato, da gumb prikaže/ skrije — enaka
 * disciplina kot demo vrata (Issue #7): gumb ne obeta nečesa, kar je
 * zaprto. Vrednost NI skrivnost (samo boolean); secreti ostanejo v env.
 */
export async function GET() {
  const configured = Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET)
  return ok({ configured })
}