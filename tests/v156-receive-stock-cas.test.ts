/**
 * v1.156.0 — prevzem na zalogo: compare-and-set zanka (brez DB).
 *
 * Zakaj ločen test: SQLite (CI) serializira pisce, zato izgubljenega prirastka
 * prek dveh sočasnih API klicev ni mogoče reproducirati — na Postgresu READ
 * COMMITTED pa je realen: oba prevzema prebereta 10 in oba zapišeta 11, seriji
 * in StockTransaction pa trdita 10 → 11. Tu zato vlogo sočasnega pisca prevzame
 * skriptiran tx: prvi CAS vrne 0 (vmes je nekdo spremenil količino), drugi
 * uspe. Brez ponovnega branja bi helper ustvaril serijo/sled na zastarelih
 * podatkih ali javil uspeh, čeprav zaloga ni bila posodobljena.
 */
import { describe, test, expect } from 'bun:test'
import {
  applyReceiveToStock,
  applyWeightedStockIncrease,
  applyTransferStockDecrease,
  type ReceiveStockInput,
  type StockTx,
  type TransferStockDecreaseTx,
  type WeightedStockIncreaseInput,
} from '../src/lib/procurement-stock'

type Row = {
  id: string
  name: string
  unit: string
  quantity: number
  costPerUnit: number
  locationId: string | null
}

const input = (over: Partial<ReceiveStockInput> = {}): ReceiveStockInput => ({
  inventoryItemId: 'inv-1',
  quantityAccepted: 1,
  unitPrice: 2,
  description: 'moka',
  locationId: 'loc-1',
  grnNumber: 'GRN-20261020-0001',
  lotNumber: 'GRN-20261020-0001-1',
  supplierId: 'sup-1',
  supplierName: 'Dobavitelj',
  expiryDate: null,
  receivedAt: new Date('2026-10-20T10:00:00Z'),
  userId: 'u-1',
  userName: 'Skladiščnik',
  ...over,
})

const weightedInput = (over: Partial<WeightedStockIncreaseInput> = {}): WeightedStockIncreaseInput => ({
  inventoryItemId: 'inv-1',
  quantity: 5,
  unitCost: 6,
  locationId: 'loc-1',
  receivedAt: new Date('2026-10-20T10:00:00Z'),
  ...over,
})

/** Skriptiran tx: zaporedje branj + izidov CAS; beleži vse klice. */
function fakeTx(reads: (Row | null)[], casOutcomes: number[]) {
  const state = {
    reads: [...reads],
    cas: [...casOutcomes],
    casArgs: [] as Array<{
      where: { id: string; quantity: unknown; costPerUnit?: unknown; locationId?: unknown }
      data: Record<string, unknown>
    }>,
    batches: [] as Record<string, unknown>[],
    stock: [] as Record<string, unknown>[],
  }
  const tx: StockTx = {
    inventoryItem: {
      findUnique: async () => state.reads.shift() ?? null,
      updateMany: async (args) => {
        state.casArgs.push(args as (typeof state.casArgs)[number])
        return { count: state.cas.shift() ?? 0 }
      },
    },
    inventoryBatch: { create: async ({ data }) => { state.batches.push(data); return data } },
    stockTransaction: { create: async ({ data }) => { state.stock.push(data); return data } },
  }
  return { tx, state }
}

const row = (quantity: number, over: Partial<Row> = {}): Row => ({
  id: 'inv-1', name: 'Moka', unit: 'kg', quantity, costPerUnit: 1, locationId: 'loc-1', ...over,
})

function fakeDecreaseTx(reads: (Row | null)[], casOutcomes: number[]) {
  type CASArgs = Parameters<TransferStockDecreaseTx['inventoryItem']['updateMany']>[0]
  const state = {
    reads: [...reads],
    cas: [...casOutcomes],
    casArgs: [] as CASArgs[],
  }
  const tx: TransferStockDecreaseTx = {
    inventoryItem: {
      findUnique: async () => state.reads.shift() ?? null,
      updateMany: async (args) => {
        state.casArgs.push(args)
        return { count: state.cas.shift() ?? 0 }
      },
    },
  }
  return { tx, state }
}

describe('v156 — applyReceiveToStock CAS', () => {
  test('sočasni pisec med branjem in zapisom: ponovno branje, končna količina 12, sled 11 → 12', async () => {
    const { tx, state } = fakeTx([row(10), row(11)], [0, 1])
    const res = await applyReceiveToStock(tx, input())

    expect(res).toEqual({ kind: 'applied', previousQty: 11, newQty: 12, costPerUnit: 1.08 })
    // CAS je bil izveden DVakrat: prvi z staro (10), drugi s svežo (11) količino
    expect(state.casArgs.length).toBe(2)
    expect(Number(state.casArgs[0].where.quantity)).toBe(10)
    expect(Number(state.casArgs[0].where.costPerUnit)).toBe(1)
    expect(state.casArgs[0].where.locationId).toBe('loc-1')
    expect(Number(state.casArgs[1].where.quantity)).toBe(11)
    expect(Number(state.casArgs[1].where.costPerUnit)).toBe(1)
    // utežena cena: (11 × 1,00 € + 1 × 2,00 €) / 12 = 1,08 €
    expect(state.batches.length).toBe(1)
    expect(state.batches[0].quantityInitial).toBe(1)
    expect(state.batches[0].unitCost).toBe(1.08)
    expect(state.stock.length).toBe(1)
    expect(state.stock[0].previousQty).toBe(11)
    expect(state.stock[0].newQty).toBe(12)
    expect(state.stock[0].costPerUnit).toBe(1.08)
    expect(state.stock[0].totalCost).toBe(2)
  })

  test('pet zaporednih trkov → contended brez stranskih učinkov (serija/sled se ne ustvarita)', async () => {
    const { tx, state } = fakeTx([row(10), row(10), row(10), row(10), row(10)], [0, 0, 0, 0, 0])
    const res = await applyReceiveToStock(tx, input())
    expect(res).toEqual({ kind: 'contended' })
    expect(state.batches.length).toBe(0)
    expect(state.stock.length).toBe(0)
  })

  test('artikel ne obstaja → missing (prevzem ga preskoči, ne pade)', async () => {
    const { tx, state } = fakeTx([null], [])
    expect(await applyReceiveToStock(tx, input())).toEqual({ kind: 'missing' })
    expect(state.casArgs.length).toBe(0)
  })

  test('tuja lokacija → foreign_location brez zapisa zaloge', async () => {
    const { tx, state } = fakeTx([row(10, { locationId: 'loc-2', name: 'Tuja moka' })], [])
    const res = await applyReceiveToStock(tx, input())
    expect(res).toEqual({ kind: 'foreign_location', inventoryName: 'Tuja moka' })
    expect(state.casArgs.length).toBe(0)
    expect(state.batches.length).toBe(0)
  })

  test('legacy artikel brez lokacije ni wildcard za lokacijski GRN', async () => {
    const { tx, state } = fakeTx([row(10, { locationId: null, name: 'Neumeščena moka' })], [])
    const res = await applyReceiveToStock(tx, input({ locationId: 'loc-1' }))
    expect(res).toEqual({ kind: 'foreign_location', inventoryName: 'Neumeščena moka' })
    expect(state.casArgs).toHaveLength(0)
    expect(state.batches).toHaveLength(0)
    expect(state.stock).toHaveLength(0)
  })
})

describe('audit — utežena cena medlokacijskega prevzema je CAS', () => {
  test('PO spremeni količino in ceno po branju: prenovljen prevzem preračuna iz svežega para', async () => {
    // Prvi bralec vidi 10 @ 1.00; sočasni PO prevzem spremeni stanje na
    // 15 @ 4.00, zato prvi CAS izgubi. Drugi izračun mora uporabiti 15 @ 4.00,
    // ne prepisati cene z uteženo vrednostjo iz zastarelega stanja.
    const { tx, state } = fakeTx(
      [row(10, { costPerUnit: 1 }), row(15, { costPerUnit: 4 })],
      [0, 1],
    )
    const res = await applyWeightedStockIncrease(tx, weightedInput())

    expect(res).toEqual({ kind: 'applied', previousQty: 15, newQty: 20, costPerUnit: 4.5 })
    expect(state.casArgs).toHaveLength(2)
    expect(Number(state.casArgs[0]?.where.quantity)).toBe(10)
    expect(Number(state.casArgs[0]?.where.costPerUnit)).toBe(1)
    expect(Number(state.casArgs[1]?.where.quantity)).toBe(15)
    expect(Number(state.casArgs[1]?.where.costPerUnit)).toBe(4)
    expect(state.casArgs[0]?.data).toMatchObject({ quantity: 15, costPerUnit: 2.67 })
    expect(state.casArgs[1]?.data).toMatchObject({ quantity: 20, costPerUnit: 4.5 })
  })
})

describe('audit — transfer dispatch odšteje iz ene CAS različice', () => {
  test('sočasni pisec spremeni količino/ceno: retry knjiži svež previous → new', async () => {
    // Odpremnica prebere 10 @ 1, vzporedni GRN pa spremeni zalogo na 15 @ 4.
    // Prvi CAS izgubi; ledger mora opisati samo odjem 5 iz svežih 15 enot.
    const { tx, state } = fakeDecreaseTx(
      [row(10, { costPerUnit: 1 }), row(15, { costPerUnit: 4 })],
      [0, 1],
    )
    const res = await applyTransferStockDecrease(tx, {
      inventoryItemId: 'inv-1',
      quantity: 5,
      locationId: 'loc-1',
    })

    expect(res).toEqual({
      kind: 'applied', inventoryName: 'Moka', previousQty: 15, newQty: 10, costPerUnit: 4,
    })
    expect(state.casArgs).toHaveLength(2)
    expect(Number(state.casArgs[0]?.where.quantity)).toBe(10)
    expect(Number(state.casArgs[0]?.where.costPerUnit)).toBe(1)
    expect(Number(state.casArgs[1]?.where.quantity)).toBe(15)
    expect(Number(state.casArgs[1]?.where.costPerUnit)).toBe(4)
    expect(state.casArgs.every((args) => args.where.locationId === 'loc-1')).toBe(true)
    expect(state.casArgs[1]?.data.quantity).toEqual({ decrement: 5 })
  })

  test('sočasni premik artikla po branju: CAS ne odšteje tuje lokacije', async () => {
    const { tx, state } = fakeDecreaseTx(
      [row(10), row(10, { locationId: 'loc-2', name: 'Premaknjena moka' })],
      [0],
    )
    expect(await applyTransferStockDecrease(tx, {
      inventoryItemId: 'inv-1', quantity: 2, locationId: 'loc-1',
    })).toEqual({ kind: 'foreign_location', inventoryName: 'Premaknjena moka' })
    expect(state.casArgs).toHaveLength(1)
    expect(state.casArgs[0]?.where.locationId).toBe('loc-1')
  })
})
