/**
 * GAPWAVE v1.311.0 (PRIMERJAVA — UTM kampanje) — sanitizacija in branje
 * prvega stika oglaševalske kampanje na spletnem naročilu.
 *
 * PRIMERJAVA §41 (POSitive »By source … with campaign UTM tags«): gost prek
 * oglasa pristane na /s/[token]?utm_source=… — parametri se zajamejo ob
 * nalaganju strani, pošljejo s POST in zapišejo v Order.utmJson (aditivni DDL,
 * admin ruta /api/admin/migrate-utm).
 *
 * VAROVALKE:
 *  - dovoljeni ključi so BELISTENI (source/medium/campaign/content) — unknown
 *    ključi zavreči, da v bazo ne pridejo skrivni podatki iz URL-ja;
 *  - vsako polje največ UTM_FIELD_MAX znakov, kontrolni znaki odstranjeni;
 *  - prazen rezultat = {} (poročilo kampanj preskoči — brez šuma).
 *
 * Shranjeno kot JSON NIZ (String stolpec — vzorec modifiersJson/allergenSnapshot,
 * ne Json tip): SQLite + Postgres pariteta brez tipovnih razlik.
 */

export const UTM_FIELD_MAX = 64
export const UTM_FIELDS = ['source', 'medium', 'campaign', 'content'] as const
export type UtmField = (typeof UTM_FIELDS)[number]
export type UtmAttribution = Partial<Record<UtmField, string>>

function clean(value: unknown): string {
  if (typeof value !== 'string') return ''
  // kontrolni znaki (vključno z novimi vrsticami) — samo tiskni ASCII/Unicode
  const stripped = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return stripped.slice(0, UTM_FIELD_MAX)
}

/** Belistena + omejena sanitizacija neznanega vhoda (URL query / POST body). */
export function sanitizeUtm(raw: unknown): UtmAttribution {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const src = raw as Record<string, unknown>
  const out: UtmAttribution = {}
  for (const field of UTM_FIELDS) {
    // podpiramo tudi "utm_source" obliko (query string jo prinese tako)
    const value = clean(src[field] ?? src[`utm_${field}`])
    if (value) out[field] = value
  }
  return out
}

/** Branje shranjenega niza; neveljaven JSON = {} (defenzivno — report nikoli ne pade). */
export function parseUtmJson(json: string | null | undefined): UtmAttribution {
  if (!json) return {}
  try {
    return sanitizeUtm(JSON.parse(json))
  } catch {
    return {}
  }
}

/** Ključ kampanje za agregacijo: "source/medium/campaign" (manjkajoča polja preskočena). */
export function utmCampaignKey(utm: UtmAttribution): string | null {
  const parts = [utm.source, utm.medium, utm.campaign].filter((p): p is string => !!p)
  return parts.length ? parts.join('/') : null
}
