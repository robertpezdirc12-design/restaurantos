/** Scripted concurrency regressions for manual inventory adjustments and their ledger snapshots. */
import { describe, expect, test } from 'bun:test'
import {
  applyInventoryAdjustment,
  type InventoryAdjustmentInput,
  type InventoryAdjustmentTx,
} from '../src/lib/inventory-adjustment-cas'

interface Row {
  id: string
  quantity: number
  minQuantity: number
  costPerUnit: number
  locationId: string | null
  ean: string
}

type UpdateArgs = Parameters<InventoryAdjustmentTx['inventoryItem']['updateMany']>[0]
type BeforeCas = (state: { current: Row }, attempt: number, args: UpdateArgs) => boolean

const row = (over: Partial<Row> = {}): Row => ({
  id: 'inv-1',
  quantity: 10,
  minQuantity: 1,
  costPerUnit: 2,
  locationId: 'loc-1',
  ean: '',
  ...over,
})

const input = (over: Partial<InventoryAdjustmentInput> = {}): InventoryAdjustmentInput => ({
  inventoryItemId: 'inv-1',
  expectedLocationId: 'loc-1',
  delta: null,
  setQuantity: null,
  minQuantity: null,
  costPerUnit: null,
  ean: undefined,
  ...over,
})

function fakeTx(initial: Row, beforeCas?: BeforeCas) {
  const state = {
    current: { ...initial },
    attempts: [] as UpdateArgs[],
  }
  const tx: InventoryAdjustmentTx = {
    inventoryItem: {
      findUnique: async () => ({ ...state.current }),
      updateMany: async (args) => {
        state.attempts.push(args)
        const attempt = state.attempts.length
        if (beforeCas?.(state, attempt, args)) return { count: 0 }
        const matches =
          state.current.id === args.where.id &&
          state.current.quantity === args.where.quantity &&
          state.current.minQuantity === args.where.minQuantity &&
          state.current.costPerUnit === args.where.costPerUnit &&
          state.current.locationId === args.where.locationId &&
          state.current.ean === args.where.ean
        if (!matches) return { count: 0 }
        Object.assign(state.current, args.data)
        return { count: 1 }
      },
    },
  }
  return { tx, state }
}

describe('audit — inventory PATCH CAS binds adjustment and ledger to one row version', () => {
  test('a concurrent receive is reread before relative increment and uses fresh cost', async () => {
    const { tx, state } = fakeTx(row(), (state, attempt) => {
      if (attempt !== 1) return false
      state.current.quantity = 14
      state.current.costPerUnit = 4
      return true
    })

    const result = await applyInventoryAdjustment(tx, input({ delta: 5 }))

    expect(result).toEqual({ kind: 'applied', previousQty: 14, newQty: 19, variance: 5, costPerUnit: 4 })
    expect(state.current.quantity).toBe(19)
    expect(state.attempts.map((attempt) => attempt.where.quantity)).toEqual([10, 14])
    expect(state.attempts[1]?.where.costPerUnit).toBe(4)
  })

  test('concurrent decrements that reach zero record only the quantity this request actually removes', async () => {
    const { tx, state } = fakeTx(row({ quantity: 5 }), (state, attempt) => {
      if (attempt !== 1) return false
      state.current.quantity = 1
      return true
    })

    const result = await applyInventoryAdjustment(tx, input({ delta: -4 }))

    expect(result).toEqual({ kind: 'applied', previousQty: 1, newQty: 0, variance: -1, costPerUnit: 2 })
    expect(state.current.quantity).toBe(0)
  })

  test('absolute setQty stays last-writer-wins but records the fresh replaced quantity', async () => {
    const { tx, state } = fakeTx(row(), (state, attempt) => {
      if (attempt !== 1) return false
      state.current.quantity = 12
      return true
    })

    const result = await applyInventoryAdjustment(tx, input({ setQuantity: 5 }))

    expect(result).toEqual({ kind: 'applied', previousQty: 12, newQty: 5, variance: -7, costPerUnit: 2 })
    expect(state.current.quantity).toBe(5)
  })

  test('a location move after authorization fails closed without a retrying write', async () => {
    const { tx, state } = fakeTx(row(), (state, attempt) => {
      if (attempt !== 1) return false
      state.current.locationId = 'loc-2'
      return true
    })

    const result = await applyInventoryAdjustment(tx, input({ delta: 1 }))

    expect(result).toEqual({ kind: 'location_changed' })
    expect(state.attempts).toHaveLength(1)
    expect(state.attempts[0]?.where.locationId).toBe('loc-1')
    expect(state.current.quantity).toBe(10)
  })

  test('metadata and quantity changes share the successful CAS state', async () => {
    const { tx, state } = fakeTx(row())

    const result = await applyInventoryAdjustment(tx, input({
      delta: 2,
      minQuantity: 3,
      costPerUnit: 4.5,
      ean: 'EAN-123',
    }))

    expect(result).toEqual({ kind: 'applied', previousQty: 10, newQty: 12, variance: 2, costPerUnit: 4.5 })
    expect(state.current).toMatchObject({ quantity: 12, minQuantity: 3, costPerUnit: 4.5, ean: 'EAN-123' })
    expect(state.attempts[0]?.data.lastRestocked).toBeInstanceOf(Date)
  })

  test('bounded contention returns a conflict instead of claiming a stale ledger pair', async () => {
    const { tx, state } = fakeTx(row(), (state) => {
      state.current.quantity += 1
      return true
    })

    const result = await applyInventoryAdjustment(tx, input({ delta: 1 }))

    expect(result).toEqual({ kind: 'contended' })
    expect(state.attempts).toHaveLength(5)
    expect(state.current.quantity).toBe(15)
  })
})
