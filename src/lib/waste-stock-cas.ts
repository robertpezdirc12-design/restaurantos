import type { Prisma } from '@prisma/client'
import { num } from '@/lib/map'

/** Decimal in production (Prisma), number in scripted concurrency tests. */
type StockQuantity = Prisma.Decimal | number

interface WasteStockRow {
  id: string
  name: string
  unit: string
  quantity: StockQuantity
  costPerUnit: StockQuantity
  locationId: string | null
}

/** Narrow transaction shape keeps the compare-and-set logic independently testable. */
export interface WasteStockTx {
  inventoryItem: {
    findUnique(args: { where: { id: string } }): Promise<WasteStockRow | null>
    updateMany(args: {
      where: { id: string; quantity: StockQuantity; costPerUnit: StockQuantity; locationId: string | null }
      data: { quantity: { decrement: number } }
    }): Promise<{ count: number }>
  }
}

export interface WasteStockDecreaseInput {
  inventoryItemId: string
  quantity: number
  /** Exact item location observed before authorization/idempotency checks (null for legacy stock). */
  expectedLocationId: string | null
}

export type WasteStockDecreaseResult =
  | { kind: 'applied'; inventoryName: string; unit: string; costPerUnit: number }
  | { kind: 'missing' }
  | { kind: 'location_changed'; inventoryName: string }
  | { kind: 'insufficient'; inventoryName: string; available: number }
  | { kind: 'contended'; inventoryName: string }

const MAX_ATTEMPTS = 5
const QTY_EPSILON = 0.0005

/**
 * Atomically debit waste from the exact item state that was validated. A retry
 * may adopt a concurrent quantity/cost update, but never a location change.
 */
export async function applyWasteStockDecrease(
  tx: WasteStockTx,
  input: WasteStockDecreaseInput,
): Promise<WasteStockDecreaseResult> {
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new RangeError('Količina odpada mora biti pozitivno končno število.')
  }

  let lastName = input.inventoryItemId
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const item = await tx.inventoryItem.findUnique({ where: { id: input.inventoryItemId } })
    if (!item) return { kind: 'missing' }
    lastName = item.name
    if (item.locationId !== input.expectedLocationId) {
      return { kind: 'location_changed', inventoryName: item.name }
    }

    const available = Math.max(0, Math.round(num(item.quantity) * 1000) / 1000)
    if (input.quantity > available + QTY_EPSILON) {
      return { kind: 'insufficient', inventoryName: item.name, available }
    }

    const cas = await tx.inventoryItem.updateMany({
      where: {
        id: item.id,
        quantity: item.quantity,
        costPerUnit: item.costPerUnit,
        locationId: item.locationId,
      },
      data: { quantity: { decrement: input.quantity } },
    })
    if (cas.count === 1) {
      return {
        kind: 'applied',
        inventoryName: item.name,
        unit: item.unit,
        costPerUnit: num(item.costPerUnit),
      }
    }
  }

  return { kind: 'contended', inventoryName: lastName }
}
