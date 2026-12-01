/**
 * OPS-8 val 2 (v1.72.0) — Nizka zaloga opozorila (RoxPos pattern).
 *
 * After stock deduction (deductStockForOrderTx in /api/furs) receives new item
 * quantities and sends one grouped push per verified inventory location for items
 * that crossed the threshold (newQty <= reorderPoint || minQuantity). State (last alert per
 * item) lives in an Integration row (name='low-stock-state', type='other') config JSON:
 *   { "itemId": "2026-02-10T12:00:00.000Z", ... }
 * State updates are claimed with config compare-and-swap before dispatch, so concurrent
 * sales cannot duplicate the same alert or lose another item's state.
 *
 * RE-ARM rule: re-alert an item ONLY if an inflow arrived since the last alert —
 * a StockTransaction with POSITIVE quantity for that item (covers types 'purchase'
 * (GRN), 'RECEIVE' (manual receipt), 'STOCKTAKE' (positive count), 'ADJUST'
 * (positive correction), 'STORNO_RETURN' (return on receipt storno)).
 *
 * Sending goes through pushEvent('LOW_STOCK', ...) → the notification matrix applies
 * (base target: warehouse + management), scoped separately to each inventory location.
 * Legacy null-location items inherit the verified order location; if no scope can
 * be established, the item is skipped rather than broadcast globally. Helper is
 * fire-and-forget and NEVER throws — callers invoke it AFTER the tx commit.
 */
import { db } from '@/lib/db'
import { num, jparse, jstr } from '@/lib/map'
import { pushEvent, type PushPayload, type PushTarget } from '@/lib/push'

export const LOW_STOCK_STATE_MARKER = 'low-stock-state'
const LOW_STOCK_STATE_ROW_ID = 'low-stock-state-row'

export type LowStockDispatcher = (eventType: 'LOW_STOCK', payload: PushPayload, target: PushTarget) => void | Promise<void>

export interface LowStockAlertItem {
  itemId: string
  label: string
  locationId: string | null
}

export interface LowStockNotifyOptions {
  /** Verified order location for legacy inventory items without an explicit location. */
  fallbackLocationId?: string | null
  /** Injectable dispatcher keeps the location target observable in regressions. */
  dispatch?: LowStockDispatcher
}

/** Item scope wins; a verified transaction scope supplies legacy null/empty item locations. */
export function lowStockAlertLocationId(
  itemLocationId: string | null | undefined,
  fallbackLocationId: string | null | undefined,
): string | null {
  const itemLocation = typeof itemLocationId === 'string' ? itemLocationId.trim() : ''
  const fallbackLocation = typeof fallbackLocationId === 'string' ? fallbackLocationId.trim() : ''
  return itemLocation || fallbackLocation || null
}

/** Group only explicitly scoped items; null-scope entries are never broadcast globally. */
export function groupLowStockByLocation(items: LowStockAlertItem[]): Map<string, LowStockAlertItem[]> {
  const groups = new Map<string, LowStockAlertItem[]>()
  for (const item of items) {
    if (!item.locationId) continue
    const group = groups.get(item.locationId) || []
    group.push(item)
    groups.set(item.locationId, group)
  }
  return groups
}

export interface LowStockDeduction {
  inventoryItemId: string
  name: string
  newQty: number
}

export interface LowStockStateConfig {
  [itemId: string]: string // lastAlertedAt ISO
}

/** Item threshold: reorderPoint when set (> 0), otherwise minQuantity. */
export function lowStockThreshold(reorderPoint: unknown, minQuantity: unknown): number {
  const rp = num(reorderPoint)
  if (rp > 0) return rp
  const mq = num(minQuantity)
  return mq > 0 ? mq : 0
}

/** Pure: is the item below the threshold at this quantity (threshold 0 = no alerts). */
export function isBelowLowStock(newQty: number, threshold: number): boolean {
  return threshold > 0 && newQty <= threshold
}

/** Pure: alert decision — no prior alert → send; with prior alert → only on re-arm (inflow). */
export function shouldSendLowStockAlert(lastAlertedAt: string | undefined, inflowSinceAlert: boolean): boolean {
  if (!lastAlertedAt) return true
  return inflowSinceAlert
}

/** Join item names for ONE grouped notification (RoxPos: max 5 + ellipsis). */
export function lowStockBody(names: string[]): string {
  const shown = names.slice(0, 5).join(', ')
  const rest = names.length - 5
  return rest > 0 ? `${shown} … (+${rest})` : shown
}

function parseState(raw: unknown): LowStockStateConfig {
  const cfg = jparse<LowStockStateConfig>(raw || '{}', {})
  return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {}
}

/** Claim low-stock items with a config CAS so overlapping sales cannot duplicate alerts or lose state. */
async function claimLowStockAlerts(items: LowStockAlertItem[], now: Date): Promise<LowStockAlertItem[]> {
  if (items.length === 0) return []
  const nowIso = now.toISOString()

  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await db.integration.findFirst({
      where: { name: LOW_STOCK_STATE_MARKER, type: 'other' },
      select: { id: true, config: true },
    })
    const state = parseState(row?.config)
    const claimedItems: LowStockAlertItem[] = []

    for (const item of items) {
      const lastAlertedAt = state[item.itemId]
      let inflowSinceAlert = false
      if (lastAlertedAt) {
        const t = new Date(lastAlertedAt)
        if (!isNaN(t.getTime())) {
          const inflow = await db.stockTransaction.count({
            where: { inventoryItemId: item.itemId, quantity: { gt: 0 }, createdAt: { gt: t } },
          })
          inflowSinceAlert = inflow > 0
        }
      }
      if (shouldSendLowStockAlert(lastAlertedAt, inflowSinceAlert)) claimedItems.push(item)
    }
    if (claimedItems.length === 0) return []

    const nextState: LowStockStateConfig = { ...state }
    for (const item of claimedItems) nextState[item.itemId] = nowIso
    const config = jstr(nextState)

    if (row) {
      const claimed = await db.integration.updateMany({
        where: { id: row.id, name: LOW_STOCK_STATE_MARKER, type: 'other', config: row.config } as never,
        data: { config },
      })
      if (claimed.count === 1) return claimedItems
      continue
    }

    // Establish a deterministic marker row with an atomic upsert, then retry
    // against its empty config; this avoids duplicate-create errors on first use.
    await db.integration.upsert({
      where: { id: LOW_STOCK_STATE_ROW_ID },
      create: {
        id: LOW_STOCK_STATE_ROW_ID,
        name: LOW_STOCK_STATE_MARKER,
        type: 'other',
        provider: 'internal',
        config: jstr({}),
        isActive: true,
        syncEnabled: false,
      },
      update: {},
    })
  }

  // Persistent contention fails closed; the next deduction can retry.
  return []
}

/**
 * Check deducted items and send one location-scoped push per group when needed.
 * Call AFTER the tx commit, passing the verified order location for legacy items.
 */
export async function maybeNotifyLowStock(
  deductions: LowStockDeduction[],
  options: LowStockNotifyOptions = {},
): Promise<void> {
  const dispatch = options.dispatch ?? pushEvent
  try {
    if (!Array.isArray(deductions) || deductions.length === 0) return

    const ids = [...new Set(deductions.map((d) => d.inventoryItemId).filter(Boolean))]
    if (ids.length === 0) return

    const items = await db.inventoryItem.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, unit: true, quantity: true, minQuantity: true, reorderPoint: true, locationId: true },
    })
    const itemById = new Map(items.map((i) => [i.id, i]))

    const candidates: LowStockAlertItem[] = []

    for (const d of deductions) {
      const item = itemById.get(d.inventoryItemId)
      if (!item) continue
      const threshold = lowStockThreshold(item.reorderPoint, item.minQuantity)
      // r3 tolerance — float drift (22.000000005) must not trigger a false alarm
      if (!isBelowLowStock(Math.round(d.newQty * 1000) / 1000, threshold)) continue
      const locationId = lowStockAlertLocationId(item.locationId, options.fallbackLocationId)
      if (!locationId) {
        console.warn(`[low-stock] skipped unscoped inventory item ${item.id}`)
        continue
      }
      candidates.push({
        itemId: d.inventoryItemId,
        label: `${item.name} (${Math.round(d.newQty * 1000) / 1000} ${item.unit})`,
        locationId,
      })
    }

    const claimed = await claimLowStockAlerts(candidates, new Date())
    if (claimed.length === 0) return

    for (const [locationId, group] of groupLowStockByLocation(claimed)) {
      await dispatch('LOW_STOCK', {
        title: 'Nizka zaloga',
        body: lowStockBody(group.map((item) => item.label)),
        url: '/dashboard?tab=zaloge',
        tag: `low-stock-${locationId}`,
      }, { roles: ['warehouse', 'manager'], locationId })
    }
  } catch (e) {
    // low-stock alerting MUST NEVER affect the fiscal flow
    console.warn('[low-stock] maybeNotifyLowStock failed (ignored):', (e as Error).message)
  }
}
