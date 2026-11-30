'use client'

/**
 * Issue #90 (QA): seja od v1.219.0 potuje prek httpOnly piškotka `ro_session`
 * (Set-Cookie ob prijavi) — isti-origin fetch ga nosi SAM (same-origin
 * privzeto). Žeton v localStorage (ro_token) ostaja SAMO kot prehod za seje,
 * prijavljene PRED tem dvigom: če obstaja, ga še priložimo kot Bearer (strežnik
 * sprejme oba transporta; getAuth preizkusi Bearer najprej, nato piškotek).
 * Nove prijave ro_token NE zapišejo več — XSS ga ne more prebrati.
 */
export function getToken(): string | null {
  if (typeof window === 'undefined') return null
  return localStorage.getItem('ro_token')
}

export function getUser(): { id: string; name: string; role: string; email?: string; locationId?: string | null; permissions?: string[] } | null {
  if (typeof window === 'undefined') return null
  const raw = localStorage.getItem('ro_user')
  return raw ? JSON.parse(raw) : null
}

/**
 * Strukturirana HTTP napaka iz `api()` — ohrani `status`, morebitno strežniško
 * `code` ter celotno telo `data` (npr. `409 Conflict`), namesto da bi klicalec
 * moral zaiti v raw `fetch()`. Je običajen `Error` z enakim `.message`, zato
 * vsa obstoječa `catch (e) { toast((e as Error).message) }` mesta delujejo
 * nespremenjeno, hkrati pa `isNetworkError()` v `offline-queue.ts` HTTP napak
 * NIKOLI ne pošlje v offline vrsto.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly data: Record<string, unknown>

  constructor(status: number, message: string, data: Record<string, unknown> = {}, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
    this.code = code
  }
}

export function isConflictError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 409
}

export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken()
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  })
  if (res.status === 401 && typeof window !== 'undefined') {
    localStorage.removeItem('ro_token')
    localStorage.removeItem('ro_user')
    // Namerno full-page:401 pomeni pretečlo/neveljavno sejo — reload pobriše
    // ves client state (zgodovino, cache, hook-e), kar router.push ne naredi.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = '/'
    throw new ApiError(401, 'unauthorized')
  }
  let raw: unknown = {}
  try {
    raw = await res.json()
  } catch (err) {
    if (res.ok && res.status !== 204 && res.status !== 205) throw err
    raw = {}
  }
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (!res.ok) {
    const msg = typeof obj.error === 'string' && obj.error ? obj.error : `Napaka zahteve (${res.status})`
    const code = typeof obj.code === 'string' ? obj.code : undefined
    throw new ApiError(res.status, msg, obj, code)
  }
  return raw as T
}

/**
 * v1.277.0: centralni formatirniki fmtEUR/fmtNumSI/fmtFixedSI so preseljeni v
 * čisti sloj '@/lib/fmt' (0 uvozov, strežniško varen — API rute jih zdaj lahko
 * uporabljajo za potisna televa in fail() napake). Ta modul jih le re-izvozi,
 * da VSI obstoječi uvozi (25 datotek) in testni pini (v276/issue71) ostanejo
 * zeleni. Ena funkcija = ena oblika (doktrina issue #71) — en sam vir resnice.
 */
export { fmtEUR, fmtNumSI, fmtFixedSI, fmtStampSI } from './fmt'

/** v1.129.0 (Toast/Square benchmark): podpisana rast v % za Δ na KPI karticah (+12,3 % / −4,5 %) */
export const fmtPctSigned = (ratio: number) => {
  if (!Number.isFinite(ratio)) return '—'
  const pct = ratio * 100
  const sign = pct > 0 ? '+' : ''
  return `${sign}${new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 1 }).format(pct)} %`
}

/** Izvoz CSV (ločilo ; + BOM za Excel, slovenske kode) */
export function downloadCSV(filename: string, rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = String(v ?? '')
    return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = rows.map((r) => r.map(esc).join(';')).join('\r\n')
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
