/**
 * Issue #15 (P1, v1.105.0) — opozorila o roku uporabe serij (lot alert).
 *
 * DNEVNI klic (cron /api/cron/daily korak lotAlert): poišči serije, katerih
 * IZRECNO določen opozorilni datum (alertDate) je pretekel — samo takšne
 * (issue #15: "Ne izpeljuj roka iz naključnega privzetega števila dni" —
 * brez alertDate NI opozorila, ne glede na bližino expiryDate).
 *
 * Stanje (en opomnik na serijo) živi v Integration vrstici
 * (name='lot-alert-state', type='other') config JSON:
 *   { "<batchId>": "2026-02-10T12:00:00.000Z", ... } — zadnji poslani opomnik.
 * RE-ARM pravilo: ponovni opomnik SAMO če je bil alertDate medtem premaknjen
 * v prihodnost in je spet pretekel (nova eksplicitna odločitev upravljavca).
 *
 * Pošiljanje: pushEvent('LOT_ALERT', ...) → matrika obvestil (base target:
 * manager + warehouse). Funkcija je fire-and-forget pri klicatelju in NIKOLI
 * ne meče (vzorec src/lib/low-stock.ts).
 */
import { db } from '@/lib/db'
import { num, jparse, jstr } from '@/lib/map'
import { pushEvent, type PushPayload, type PushTarget } from '@/lib/push'
import { lotGovernanceColumnsReady } from '@/lib/lot-governance'

export const LOT_ALERT_STATE_MARKER = 'lot-alert-state'
const LOT_ALERT_STATE_ROW_ID = 'lot-alert-state-row'

export interface LotAlertRow {
  id: string
  lotNumber: string
  itemName: string
  unit: string
  alertDate: Date
  expiryDate: Date | null
  quantityRemaining: number
  locationId: string
  supplierName: string
}

/** Resolve a lot's notification scope; conflicting or wholly unscoped rows fail closed. */
export function lotAlertLocationId(
  batchLocationId: string | null | undefined,
  itemLocationId: string | null | undefined,
): string | null {
  const batchLocation = batchLocationId || null
  const itemLocation = itemLocationId || null
  if (batchLocation && itemLocation && batchLocation !== itemLocation) return null
  return batchLocation ?? itemLocation
}

export type LotAlertDispatcher = (eventType: 'LOT_ALERT', payload: PushPayload, target: PushTarget) => void | Promise<void>

export type LotAlertStateConfig = Record<string, string> // batchId → lastAlertedAt ISO

/** Pure: ali je opozorilo upravičeno (alertDate pretekel, še ni bilo poslano). */
export function shouldSendLotAlert(alertDate: Date, now: Date, lastAlertedAt: string | undefined): boolean {
  if (alertDate.getTime() > now.getTime()) return false
  if (!lastAlertedAt) return true
  // re-arm: alertDate je bil po zadnjem opomniku premaknjen v prihodnost in je
  // spet pretekel — nova izrecna odločitev upravljavca
  return new Date(lastAlertedAt).getTime() < alertDate.getTime()
}

/** Pure: grupirana vsebina opomnika (največ 5 serij + števec). */
export function lotAlertBody(rows: LotAlertRow[]): string {
  const shown = rows.slice(0, 5).map((r) => `${r.itemName} (${r.lotNumber})`).join(', ')
  const rest = rows.length - 5
  return rest > 0 ? `${shown} … (+${rest})` : shown
}

function parseState(raw: unknown): LotAlertStateConfig {
  const cfg = jparse<LotAlertStateConfig>(raw || '{}', {})
  return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {}
}

/**
 * Atomically claim due batch IDs before dispatch. An overlapping cron invocation
 * must either win the config compare-and-swap or re-read the winner's state;
 * read/merge/write after dispatch could send duplicates and lose other IDs.
 */
async function claimDueAlerts(rows: LotAlertRow[], now: Date): Promise<LotAlertRow[]> {
  if (rows.length === 0) return []
  const nowIso = now.toISOString()

  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await db.integration.findFirst({
      where: { name: LOT_ALERT_STATE_MARKER, type: 'other' },
      select: { id: true, config: true },
    })
    const state = parseState(row?.config)
    const due = rows.filter((r) => shouldSendLotAlert(r.alertDate, now, state[r.id]))
    if (due.length === 0) return []

    const nextState: LotAlertStateConfig = { ...state }
    for (const r of due) nextState[r.id] = nowIso
    const config = jstr(nextState)

    if (row) {
      const claimed = await db.integration.updateMany({
        // config is String in the SQLite mirror and Json in PostgreSQL; both
        // support scalar equality for the exact value previously read.
        where: { id: row.id, name: LOT_ALERT_STATE_MARKER, type: 'other', config: row.config } as never,
        data: { config },
      })
      if (claimed.count === 1) return due
      continue
    }

    // Establish the marker with an atomic upsert; concurrent first runs then
    // retry against its empty config and compete on the same CAS as later runs.
    await db.integration.upsert({
      where: { id: LOT_ALERT_STATE_ROW_ID },
      create: {
        id: LOT_ALERT_STATE_ROW_ID,
        name: LOT_ALERT_STATE_MARKER,
        type: 'other',
        provider: 'internal',
        config: jstr({}),
        isActive: true,
        syncEnabled: false,
      },
      update: {},
    })
  }

  // Persistent contention fails closed; the next daily run can retry.
  return []
}

/**
 * Dnevni pregled opozorilnih datumov serij. Vrne število poslanih opomnikov
 * (0 = nič za poslati / lot-governance stolpci še niso aplicirani).
 * Klicatelj: cron daily (try/catch izoliran korak).
 */
export async function runDailyLotAlerts(now: Date = new Date(), dispatch: LotAlertDispatcher = pushEvent): Promise<number> {
  try {
    if (!(await lotGovernanceColumnsReady())) return 0

    const rows = await db.inventoryBatch.findMany({
      where: {
        status: { in: ['ACTIVE', 'active'] },
        quantityRemaining: { gt: 0 },
        alertDate: { not: null, lte: now },
      },
      take: 100,
      select: {
        id: true, lotNumber: true, alertDate: true, expiryDate: true,
        quantityRemaining: true, locationId: true, supplierName: true, unit: true,
        InventoryItem: { select: { name: true, unit: true, locationId: true } },
      },
    })

    const scopedCandidates: LotAlertRow[] = []
    for (const r of rows) {
      const locationId = lotAlertLocationId(r.locationId, r.InventoryItem?.locationId)
      if (!locationId) {
        console.warn(`[lot-alert] skipped unscoped or cross-location batch ${r.id}`)
        continue
      }
      scopedCandidates.push({
        id: r.id,
        lotNumber: r.lotNumber,
        itemName: r.InventoryItem?.name || r.lotNumber,
        unit: r.InventoryItem?.unit || r.unit || '',
        alertDate: r.alertDate as Date,
        expiryDate: r.expiryDate,
        quantityRemaining: num(r.quantityRemaining),
        locationId,
        supplierName: r.supplierName || '',
      })
    }

    // Claim before dispatch: concurrent daily invocations compete on one CAS,
    // and only the winner sends each batch's alert.
    const due = await claimDueAlerts(scopedCandidates, now)
    if (due.length === 0) return 0

    // Send separately per verified resource location — never treat a null lot scope as global.
    const byLocation = new Map<string, LotAlertRow[]>()
    for (const r of due) {
      const list = byLocation.get(r.locationId) || []
      list.push(r)
      byLocation.set(r.locationId, list)
    }

    for (const [locKey, list] of byLocation) {
      void dispatch(
        'LOT_ALERT',
        {
          title: 'Opozorilo: rok uporabe serij',
          body: `Pretekel opozorilni datum: ${lotAlertBody(list)}`,
          url: '/dashboard?tab=zaloga',
          tag: `lot-alert-${locKey}-${now.toISOString().slice(0, 10)}`,
        },
        { roles: ['manager', 'warehouse'], locationId: locKey },
      )
    }

    return due.length
  } catch (e) {
    console.warn('[lot-alert] runDailyLotAlerts failed (ignored):', (e as Error).message)
    return 0
  }
}
