/** Regression coverage for allocation-time lot governance CAS. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { allocateBatchesTx, ExplicitBatchError } from '../src/lib/batch-allocate'
import { __resetLotGovernanceCacheForTests, __setLotGovernanceCacheForTests } from '../src/lib/lot-governance'

interface BatchRow {
  id: string
  inventoryItemId: string
  locationId: string | null
  lotNumber: string
  status: string
  quantityRemaining: number
  expiryDate: Date | null
  removalDate: Date | null
}

function fakeTx(initial: BatchRow, opts: {
  beforeCas?: (row: BatchRow) => void
  forcedFailures?: number
} = {}) {
  const state = { batch: { ...initial }, casWhere: [] as Record<string, unknown>[], calls: 0 }
  const matches = (where: Record<string, unknown>) => {
    const row = state.batch
    return where.id === row.id
      && where.inventoryItemId === row.inventoryItemId
      && where.locationId === row.locationId
      && where.status === row.status
      && Number(where.quantityRemaining) === row.quantityRemaining
      && where.expiryDate === row.expiryDate
      && where.removalDate === row.removalDate
  }
  const tx = {
    inventoryBatch: {
      findUnique: async () => ({ ...state.batch }),
      findMany: async () => [{ ...state.batch }],
      updateMany: async (args: { where: Record<string, unknown>; data: { quantityRemaining: { decrement: number } } }) => {
        state.calls++
        state.casWhere.push(args.where)
        if (state.calls === 1) opts.beforeCas?.(state.batch)
        if (state.calls <= (opts.forcedFailures ?? 0) || !matches(args.where)) return { count: 0 }
        state.batch.quantityRemaining -= args.data.quantityRemaining.decrement
        return { count: 1 }
      },
    },
  }
  return { tx, state }
}

const batch = (over: Partial<BatchRow> = {}): BatchRow => ({
  id: 'batch-1',
  inventoryItemId: 'item-1',
  locationId: 'loc-1',
  lotNumber: 'LOT-1',
  status: 'ACTIVE',
  quantityRemaining: 5,
  expiryDate: new Date('2099-01-01T00:00:00Z'),
  removalDate: null,
  ...over,
})

beforeEach(() => __setLotGovernanceCacheForTests(true))
afterEach(() => __resetLotGovernanceCacheForTests())

describe('audit — serijska alokacija ponovno CAS-preveri governance stanje', () => {
  test('FEFO ne porabi serije, ki gre v karanteno po začetnem branju', async () => {
    const { tx, state } = fakeTx(batch(), { beforeCas: (row) => { row.status = 'QUARANTINE' } })
    const result = await allocateBatchesTx(tx as never, 'item-1', 2, { locationId: 'loc-1' })

    expect(result).toEqual({ allocations: [], untracked: 2 })
    expect(state.batch.quantityRemaining).toBe(5)
    expect(state.batch.status).toBe('QUARANTINE')
    expect(state.casWhere[0]).toMatchObject({ status: 'ACTIVE', locationId: 'loc-1' })
    expect(state.casWhere[0]?.removalDate).toBeNull()
  })

  test('izrecna serija se zavrne, če je po branju blokirana', async () => {
    const { tx, state } = fakeTx(batch(), { beforeCas: (row) => { row.status = 'RECALLED' } })
    let error: unknown
    try {
      await allocateBatchesTx(tx as never, 'item-1', 2, { locationId: 'loc-1', onlyBatchId: 'batch-1' })
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(ExplicitBatchError)
    expect((error as ExplicitBatchError).status).toBe(409)
    expect(state.batch.quantityRemaining).toBe(5)
    expect(state.casWhere[0]).toMatchObject({ status: 'ACTIVE', locationId: 'loc-1' })
  })

  test('FEFO CAS zajame premik lota na drugo lokacijo, namesto da bi ga odpisal', async () => {
    const { tx, state } = fakeTx(batch(), { beforeCas: (row) => { row.locationId = 'loc-2' } })
    const result = await allocateBatchesTx(tx as never, 'item-1', 2, { locationId: 'loc-1' })

    expect(result).toEqual({ allocations: [], untracked: 2 })
    expect(state.batch.quantityRemaining).toBe(5)
    expect(state.casWhere[0]?.locationId).toBe('loc-1')
  })

  test('ponavljajoči se CAS trki štejejo količino brez serije samo enkrat', async () => {
    const { tx, state } = fakeTx(batch(), { forcedFailures: 3 })
    const result = await allocateBatchesTx(tx as never, 'item-1', 2, { locationId: 'loc-1' })

    expect(result).toEqual({ allocations: [], untracked: 2 })
    expect(state.calls).toBe(3)
    expect(state.batch.quantityRemaining).toBe(5)
  })

  test('stocktake locks aggregate rows in stable order before movement ledger and FEFO lots', () => {
    const route = readFileSync(resolve(import.meta.dir, '../src/app/api/stocktakes/[id]/approve/route.ts'), 'utf8')
    const itemCas = route.indexOf('const stockCas = await tx.inventoryItem.updateMany')
    const movementRead = route.indexOf('const movementRows = countedItemIds.length')
    const lotCas = route.indexOf('await allocateBatchesTx(tx, line.inventoryItemId')

    expect(route).toContain('[...countedLines].sort((a, b) => a.inventoryItemId.localeCompare(b.inventoryItemId))')
    expect(itemCas).toBeGreaterThanOrEqual(0)
    expect(movementRead).toBeGreaterThan(itemCas)
    expect(lotCas).toBeGreaterThan(movementRead)
  })
})
