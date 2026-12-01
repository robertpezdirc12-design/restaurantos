/** Regression coverage for waste stock compare-and-set under concurrent movement. */
import { describe, expect, test } from 'bun:test'
import { applyWasteStockDecrease, type WasteStockTx } from '../src/lib/waste-stock-cas'

interface Row {
  id: string
  name: string
  unit: string
  quantity: number
  costPerUnit: number
  locationId: string | null
}

const row = (over: Partial<Row> = {}): Row => ({
  id: 'inv-1',
  name: 'Moka',
  unit: 'kg',
  quantity: 10,
  costPerUnit: 2,
  locationId: 'loc-1',
  ...over,
})

function fakeTx(reads: Row[], casOutcomes: number[], beforeCas?: (state: { current: Row }) => void) {
  const state = {
    current: { ...reads[0]! },
    reads: [...reads.slice(1)],
    firstRead: true,
    outcomes: [...casOutcomes],
    cas: [] as Array<{ where: { id: string; quantity: unknown; costPerUnit: unknown; locationId: string | null } }>,
  }
  const tx: WasteStockTx = {
    inventoryItem: {
      findUnique: async () => {
        if (state.firstRead) {
          state.firstRead = false
          return { ...state.current }
        }
        const next = state.reads.shift()
        if (next) state.current = { ...next }
        return { ...state.current }
      },
      updateMany: async (args) => {
        state.cas.push(args)
        beforeCas?.(state)
        return { count: state.outcomes.shift() ?? 0 }
      },
    },
  }
  return { tx, state }
}

describe('audit — waste aggregate decrement pins quantity, cost, and location', () => {
  test('a location move between read and CAS cannot debit the foreign location', async () => {
    const { tx, state } = fakeTx([row()], [0, 1], ({ current }) => { current.locationId = 'loc-2' })
    const result = await applyWasteStockDecrease(tx, {
      inventoryItemId: 'inv-1', quantity: 2, expectedLocationId: 'loc-1',
    })

    expect(result).toEqual({ kind: 'location_changed', inventoryName: 'Moka' })
    expect(state.cas).toHaveLength(1)
    expect(state.cas[0]?.where.locationId).toBe('loc-1')
    expect(state.cas[0]?.where.quantity).toBe(10)
    expect(state.cas[0]?.where.costPerUnit).toBe(2)
  })

  test('a concurrent quantity/cost update is reread before the debit is accepted', async () => {
    const { tx, state } = fakeTx([row(), row({ quantity: 15, costPerUnit: 4 })], [0, 1])
    const result = await applyWasteStockDecrease(tx, {
      inventoryItemId: 'inv-1', quantity: 5, expectedLocationId: 'loc-1',
    })

    expect(result).toEqual({ kind: 'applied', inventoryName: 'Moka', unit: 'kg', costPerUnit: 4 })
    expect(state.cas).toHaveLength(2)
    expect(state.cas[0]?.where).toMatchObject({ quantity: 10, costPerUnit: 2, locationId: 'loc-1' })
    expect(state.cas[1]?.where).toMatchObject({ quantity: 15, costPerUnit: 4, locationId: 'loc-1' })
  })

  test('legacy null-location inventory remains valid only while it stays null', async () => {
    const { tx, state } = fakeTx([row({ locationId: null })], [1])
    const result = await applyWasteStockDecrease(tx, {
      inventoryItemId: 'inv-1', quantity: 1, expectedLocationId: null,
    })

    expect(result.kind).toBe('applied')
    expect(state.cas[0]?.where.locationId).toBeNull()
  })
})
