import type { Prisma } from '@prisma/client'
import { num } from '@/lib/map'

type DecimalValue = Prisma.Decimal | number

interface InventoryAdjustmentRow {
  id: string
  quantity: DecimalValue
  minQuantity: DecimalValue
  costPerUnit: DecimalValue
  locationId: string | null
  ean: string
}

interface InventoryAdjustmentWhere {
  id: string
  quantity: DecimalValue
  minQuantity: DecimalValue
  costPerUnit: DecimalValue
  locationId: string | null
  ean: string
}

interface InventoryAdjustmentData {
  quantity?: number
  minQuantity?: number
  costPerUnit?: number
  ean?: string
  lastRestocked?: Date
}

/** Narrow transaction shape for scripted stale-read/CAS regression tests. */
export interface InventoryAdjustmentTx {
  inventoryItem: {
    findUnique(args: {
      where: { id: string }
      select: { id: true; quantity: true; minQuantity: true; costPerUnit: true; locationId: true; ean: true }
    }): Promise<InventoryAdjustmentRow | null>
    updateMany(args: {
      where: InventoryAdjustmentWhere
      data: InventoryAdjustmentData
    }): Promise<{ count: number }>
  }
}

export interface InventoryAdjustmentInput {
  inventoryItemId: string
  /** Location authorized by the caller before entering the transaction. */
  expectedLocationId: string | null
  /** Relative adjustment. Negative values preserve the route's floor-at-zero behavior. */
  delta: number | null
  /** Absolute set quantity; applied when delta is absent or zero. */
  setQuantity: number | null
  minQuantity: number | null
  costPerUnit: number | null
  /** undefined means do not change; empty string clears the EAN. */
  ean: string | undefined
}

export type InventoryAdjustmentResult =
  | { kind: 'applied'; previousQty: number; newQty: number; variance: number; costPerUnit: number }
  | { kind: 'missing' }
  | { kind: 'location_changed' }
  | { kind: 'contended' }

const MAX_ATTEMPTS = 5
const roundQty3 = (value: number) => Math.round(value * 1000) / 1000

/**
 * Apply a manual inventory PATCH against the exact row version that was read.
 * Relative deltas retry on fresh state; absolute setQty remains last-writer-wins,
 * but its ledger pair always describes the state actually replaced. Metadata
 * fields are included in the same CAS so a concurrent patch cannot be silently
 * overwritten or move the write outside the location the caller authorized.
 */
export async function applyInventoryAdjustment(
  tx: InventoryAdjustmentTx,
  input: InventoryAdjustmentInput,
): Promise<InventoryAdjustmentResult> {
  for (const value of [input.delta, input.setQuantity, input.minQuantity, input.costPerUnit]) {
    if (value !== null && !Number.isFinite(value)) {
      throw new RangeError('Vrednost prilagoditve zaloge mora biti končno število.')
    }
  }

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const current = await tx.inventoryItem.findUnique({
      where: { id: input.inventoryItemId },
      select: { id: true, quantity: true, minQuantity: true, costPerUnit: true, locationId: true, ean: true },
    })
    if (!current) return { kind: 'missing' }
    if (current.locationId !== input.expectedLocationId) return { kind: 'location_changed' }

    const previousQty = roundQty3(num(current.quantity))
    let newQty = previousQty
    let writeQuantity = false
    if (input.delta !== null && input.delta > 0) {
      newQty = roundQty3(previousQty + input.delta)
      writeQuantity = true
    } else if (input.delta !== null && input.delta < 0) {
      newQty = Math.max(0, roundQty3(previousQty + input.delta))
      writeQuantity = true
    } else if (input.setQuantity !== null) {
      newQty = roundQty3(input.setQuantity)
      writeQuantity = true
    }

    const data: InventoryAdjustmentData = {
      ...(writeQuantity ? { quantity: newQty } : {}),
      ...(input.delta !== null && input.delta > 0 ? { lastRestocked: new Date() } : {}),
      ...(input.minQuantity !== null ? { minQuantity: input.minQuantity } : {}),
      ...(input.costPerUnit !== null ? { costPerUnit: input.costPerUnit } : {}),
      ...(input.ean !== undefined ? { ean: input.ean } : {}),
    }

    const cas = await tx.inventoryItem.updateMany({
      where: {
        id: current.id,
        quantity: current.quantity,
        minQuantity: current.minQuantity,
        costPerUnit: current.costPerUnit,
        locationId: current.locationId,
        ean: current.ean,
      },
      data,
    })
    if (cas.count === 1) {
      return {
        kind: 'applied',
        previousQty,
        newQty,
        variance: roundQty3(newQty - previousQty),
        costPerUnit: input.costPerUnit ?? num(current.costPerUnit),
      }
    }
  }

  return { kind: 'contended' }
}
