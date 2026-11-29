/**
 * Issue #15 (P1, v1.105.0) — sledljivost serij: lot governance.
 *
 * Čista matematika + Prisma where-pomočniki (brez neposrednega db uvoza —
 * testabilno enako kot allergen-catalog). Pokriva:
 *  - statuse serije: ACTIVE / EXHAUSTED / QUARANTINE / RECALLED
 *    (status je PROST niz v shemi — brez DDL za nove vrednosti);
 *  - blokada uporabe: karantena/odpoklic/pretečeno/odstranitveni datum
 *    preprečijo NOVO razknjižbo (FEFO v lib/inventory.ts + pripravi);
 *  - klasifikacija serije za sezname (poteče kmalu / pretečeno / karantena /
 *    odpoklic / izčrpano / brez roka);
 *  - validacija datuma: alertDate ≤ removalDate ≤ expiryDate (izrecne
 *    vrednosti upravljavca — NO privzetega števila dni).
 *
 * PRAVILA (issue #15):
 *  - Odpoklic NE razveljavi izračun zalohistorije — agregatna količina ostane
 *    resnica fizične zaloge; blokirana serija samo NI več razpoložljiva za
 *    NOVE razknjižbe (allocate-skip + note "brez serije").
 *  - Sprostitev karantene je IZRECEN korak z razlogom (releaseNote) — nikoli
 *    tiha (storno vračilo ohrani blokiran status).
 *  - RECALLED je TERMINALEN — sprostitev ni mogoča (409), fizika odstranitve
 *    gre skozi obstoječi odpis (waste), ne skozi "release".
 */
import { num } from '@/lib/map'
import type { Prisma } from '@prisma/client'
import { isMissingSchemaError } from '@/lib/prisma-missing'
import { isLocalDatabaseUrl } from '@/lib/runtime-info'

/* ───────────────────── pre-DDL degradacija (prod okno) ───────────────────── */

export const LOT_GOVERNANCE_COLUMNS = [
  'alertDate',
  'removalDate',
  'holdReason',
  'holdAt',
  'holdById',
  'holdRef',
  'releaseAt',
  'releaseById',
  'releaseNote',
] as const

/**
 * Ali lot-governance stolpci (alertDate, removalDate, hold*, release*) že obstajajo
 * v DB? Prisma klient jih generira ob BUILD času — select/findMany jih zahteva
 * takoj, produkcijski Postgres pa jih dobi šele z DDL (konzola). Ta probe
 * (60 s TTL za false po vzorcu haccp-plans/expenses-categories, da tople Lambda
 * instance po DDL kliku na drugi instanci ne ostanejo ujete na legacy poti)
 * omogoča VROČI POTI (FEFO ob plačilu!) degradacijo na legacy where/select —
 * prodaja NIKOLI ne sme pasti na šemu.
 */
const PROBE_FALSE_TTL_MS = 60_000
let lotColsCache: { value: boolean; at: number } | null = null
let lotColsEpoch = 0

/**
 * @param exec — queryable, ki ga uporabimo namesto globalnega `db`.
 *   1) Prisma 7 (libsql adapter, lokalna/CI SQLite datoteka): `tx` in globalni
 *      `db` delita ISTI client — klic globalnega `db.$queryRawUnsafe` ZNOTRAJ
 *      transakcije, ki je že zapisala (npr. FEFO alokacija po `updateMany`),
 *      počaka na lastno transakcijo in pade čez Prisma default timeout 5000 ms
 *      ("A query cannot be executed on an expired transaction"). Znotraj
 *      transakcije zato podaj `tx`.
 *   2) PostgreSQL (produkcija): surov `SELECT "alertDate" ... FROM "InventoryBatch"`
 *      znotraj odprte transakcije `tx` ob manjkajočih stolpcih sproži napako 42703
 *      in postavi CELOTNO transakcijo v stanje `25P02` (current transaction is aborted),
 *      tako da pade vsak naslednji stavek v `tx`. Zato poizvedujemo po sistemskem
 *      katalogu (`information_schema.columns` na Postgresu, `PRAGMA table_info` na
 *      SQLite), ki ob manjkajočih stolpcih vrne prazen/delni rezultat BREZ SQL napake.
 */
export async function lotGovernanceColumnsReady(
  exec?: { $queryRawUnsafe: (query: string) => Promise<unknown> },
): Promise<boolean> {
  if (lotColsCache !== null) {
    if (lotColsCache.value || Date.now() - lotColsCache.at < PROBE_FALSE_TTL_MS) {
      return lotColsCache.value
    }
    lotColsCache = null
  }
  const epoch = lotColsEpoch
  try {
    const runner = exec ?? (await import('@/lib/db')).db
    const useSqlite = isLocalDatabaseUrl(process.env.DATABASE_URL) || !process.env.DATABASE_URL?.trim()
    let ready: boolean
    if (useSqlite) {
      const rows = (await runner.$queryRawUnsafe(`PRAGMA table_info("InventoryBatch")`)) as Array<{ name?: unknown }>
      const present = new Set((Array.isArray(rows) ? rows : []).map((r) => String(r.name ?? '')))
      ready = LOT_GOVERNANCE_COLUMNS.every((c) => present.has(c))
    } else {
      const colList = LOT_GOVERNANCE_COLUMNS.map((c) => `'${c}'`).join(', ')
      const rows = (await runner.$queryRawUnsafe(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'InventoryBatch' AND column_name IN (${colList})`,
      )) as Array<{ column_name?: unknown }>
      const present = new Set((Array.isArray(rows) ? rows : []).map((r) => String(r.column_name ?? '')))
      ready = LOT_GOVERNANCE_COLUMNS.every((c) => present.has(c))
    }
    const latest = lotColsCache as { value: boolean; at: number } | null
    if (epoch === lotColsEpoch && !(latest?.value && !ready)) {
      lotColsCache = { value: ready, at: Date.now() }
    }
    return ready
  } catch (e) {
    if (isMissingSchemaError(e)) {
      const latest = lotColsCache as { value: boolean; at: number } | null
      if (epoch === lotColsEpoch && !latest?.value) {
        lotColsCache = { value: false, at: Date.now() }
      }
      return false
    }
    throw e
  }
}

/** Ponastavi probe cache (po DDL apliciranju). */
export function resetLotGovernanceProbe(): void {
  lotColsEpoch++
  lotColsCache = null
}

/** test hook: poščisti cache (simulacija pre-DDL stanja) */
export function __resetLotGovernanceCacheForTests(): void {
  lotColsEpoch++
  lotColsCache = null
}

/** test hook: VSILI cache vrednost (false = simulacija pre-DDL produkcijskega okna) */
export function __setLotGovernanceCacheForTests(v: boolean | null): void {
  lotColsEpoch++
  lotColsCache = v === null ? null : { value: v, at: Date.now() }
}

/** eksplicitni select za FEFO — legacy (brez novih stolpcev) ali poln. */
export const BATCH_SELECT_LEGACY = {
  id: true,
  inventoryItemId: true,
  lotNumber: true,
  status: true,
  quantityRemaining: true,
  expiryDate: true,
  receivedAt: true,
  unitCost: true,
} as const

export const BATCH_SELECT_FULL = {
  ...BATCH_SELECT_LEGACY,
  removalDate: true,
  alertDate: true,
} as const

/* ───────────────────────── statusi + blokada ───────────────────────── */

export const BATCH_STATUS = {
  ACTIVE: 'ACTIVE',
  EXHAUSTED: 'EXHAUSTED',
  QUARANTINE: 'QUARANTINE',
  RECALLED: 'RECALLED',
} as const

/** Statuse, ki preprečujejo novo razknjižbo (uporabo) serije. */
export const BLOCKED_STATUSES: readonly string[] = [BATCH_STATUS.QUARANTINE, BATCH_STATUS.RECALLED]

export function isBlockedStatus(status: unknown): boolean {
  return typeof status === 'string' && BLOCKED_STATUSES.includes(status.toUpperCase())
}

/** Toleranten match statusa (legacy 'active' iz receive poti pred v1.105.0). */
export function isActiveStatus(status: unknown): boolean {
  return typeof status === 'string' && status.toUpperCase() === BATCH_STATUS.ACTIVE
}

/* ───────────────────────── FEFO where + sort ───────────────────────── */

/**
 * Prisma where-pogoj za RAZPOLOŽLJIVE serije (FEFO vir):
 *  - status ACTIVE (tolerantno 'active' legacy);
 *  - quantityRemaining > 0;
 *  - rok: null (neznan — uporaben, a FEFO zadnji) ALI v prihodnosti;
 *  - removalDate: null ALI v prihodnosti (datum odstranitve iz zaloge).
 * KARANTENA/ODPOKLIČ/PRETEČENO/ODSTRANJENO so IZKLJUČENI iz nove razknjižbe.
 */
export function usableBatchWhere(now: Date): Prisma.InventoryBatchWhereInput {
  return {
    status: { in: [BATCH_STATUS.ACTIVE, 'active'] },
    quantityRemaining: { gt: 0 },
    AND: [
      { OR: [{ expiryDate: null }, { expiryDate: { gt: now } }] },
      { OR: [{ removalDate: null }, { removalDate: { gt: now } }] },
    ],
  }
}

/** Pre-DDL varianta: brez removalDate pogoja (stolpec še ne obstaja v DB). */
export function usableBatchWhereLegacy(now: Date): Prisma.InventoryBatchWhereInput {
  return {
    status: { in: [BATCH_STATUS.ACTIVE, 'active'] },
    quantityRemaining: { gt: 0 },
    OR: [{ expiryDate: null }, { expiryDate: { gt: now } }],
  }
}

/**
 * Klasifikacija serije (sezlivi pojavi za UI + sezname GET /batches?filter=):
 *  - 'recalled'   — odpoklic (terminalen, blokiran)
 *  - 'quarantined'— karantena (blokiran do izrecne sprostitve)
 *  - 'expired'    — rok uporabe je pretekel (blokiran za novo razknjižbo)
 *  - 'removal_due'— datum odstranitve je pretekel (blokiran)
 *  - 'exhausted'  — količina izčrpana
 *  - 'unknown_expiry' — rok NI nastavljen (sledljivostna vrzel — vidna)
 *  - 'alert'      — opozorilni datum je pretekel / rok ≤ 7 dni (še uporaben)
 *  - 'ok'         — zdrava serija z rokom
 * Blokirane klasifikacije se prenesejo ZGODAJ (recall > karantena > poteklo >
 * odstranitev > izčrpano), ker je za odločanje najpomembnejša najhujša ovira.
 */
export type BatchBucket =
  | 'recalled'
  | 'quarantined'
  | 'expired'
  | 'removal_due'
  | 'exhausted'
  | 'unknown_expiry'
  | 'alert'
  | 'ok'

export function batchBucket(
  b: {
    status: string
    quantityRemaining: unknown
    expiryDate?: Date | string | null
    alertDate?: Date | string | null
    removalDate?: Date | string | null
  },
  now: Date = new Date(),
): BatchBucket {
  const st = (b.status || '').toUpperCase()
  if (st === BATCH_STATUS.RECALLED) return 'recalled'
  if (st === BATCH_STATUS.QUARANTINE) return 'quarantined'
  const qty = num(b.quantityRemaining)
  if (qty <= 0.0005) return 'exhausted'
  const exp = toDate(b.expiryDate)
  const rem = toDate(b.removalDate)
  const alert = toDate(b.alertDate)
  if (exp !== null && exp.getTime() <= now.getTime()) return 'expired'
  if (rem !== null && rem.getTime() <= now.getTime()) return 'removal_due'
  if (exp === null) return 'unknown_expiry'
  if ((alert !== null && alert.getTime() <= now.getTime()) || exp.getTime() - now.getTime() <= 7 * 86_400_000) {
    return 'alert'
  }
  return 'ok'
}

/** Ali klasifikacija preprečuje novo razknjižbo? */
export function bucketBlocksUse(bucket: BatchBucket): boolean {
  return bucket === 'recalled' || bucket === 'quarantined' || bucket === 'expired' || bucket === 'removal_due'
}

/* ───────────────────────── datum validacija ───────────────────────── */

export interface LotDateInput {
  alertDate?: Date | null
  removalDate?: Date | null
  expiryDate?: Date | null
}

export interface LotDateValidation {
  ok: boolean
  error?: string
}

function toDate(v: Date | string | null | undefined): Date | null {
  if (v === null || v === undefined) return null
  const d = v instanceof Date ? v : new Date(v)
  return isNaN(d.getTime()) ? null : d
}

/**
 * Poslovno pravilo datumov (Odoo removal-strategy + issue #15):
 *  opozorilni datum ≤ datum odstranitve ≤ rok uporabe — kadar sta vpisana.
 * NULL = vrednost ni določena (NE izpeljujemo privzetih dni).
 */
export function validateLotDates(d: LotDateInput): LotDateValidation {
  const alert = toDate(d.alertDate)
  const removal = toDate(d.removalDate)
  const expiry = toDate(d.expiryDate)
  if (alert && removal && alert.getTime() > removal.getTime()) {
    return { ok: false, error: 'Opozorilni datum mora biti pred ali enak datumu odstranitve.' }
  }
  if (alert && expiry && alert.getTime() > expiry.getTime()) {
    return { ok: false, error: 'Opozorilni datum mora biti pred ali enak roku uporabe.' }
  }
  if (removal && expiry && removal.getTime() > expiry.getTime()) {
    return { ok: false, error: 'Datum odstranitve mora biti pred ali enak roku uporabe.' }
  }
  return { ok: true }
}

/* ───────────────────────── FEFO vrstni red ───────────────────────── */

/**
 * Dialekt-determinističen FEFO vrstni red (v pomnilniku):
 *  1. učinkovita razpoložljivost = removalDate ?? expiryDate (NULL = +∞ zadnji —
 *     SQLite ASC da NULL PRVE, Postgres ZADNJE; pomnilniški sort poenoti);
 *  2. receivedAt (starejši sprejem prvi).
 * Podani seznam mora biti ŽE filtriran na uporabne serije (usableBatchWhere).
 */
export function sortUsableFefo<T extends { removalDate?: Date | string | null; expiryDate?: Date | string | null; receivedAt?: Date | string | null }>(
  batches: readonly T[],
): T[] {
  const eff = (b: T) => {
    const r = toDate(b.removalDate)
    if (r !== null) return r.getTime()
    const e = toDate(b.expiryDate)
    return e !== null ? e.getTime() : Number.POSITIVE_INFINITY
  }
  const rec = (b: T) => {
    const r = toDate(b.receivedAt)
    return r !== null ? r.getTime() : 0
  }
  return [...batches].sort((a, b) => eff(a) - eff(b) || rec(a) - rec(b))
}
