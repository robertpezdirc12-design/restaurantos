/**
 * Audit regression: batch-preparation routes must enforce the same location
 * boundary as inventory APIs and must claim a DRAFT before stock mutations.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { db } from '../src/lib/db'
import { createToken, employeePinFields } from '../src/lib/auth'
import { sweepTestFixtures } from './helpers/fixture-sweep'
import { GET as batchesGET, POST as batchesPOST } from '../src/app/api/batch-preparations/route'
import { PATCH as batchPATCH } from '../src/app/api/batch-preparations/[id]/route'

const P = 'audit-bprep-'
const RUN = Date.now().toString(36)

let locA = ''
let locB = ''
let managerA = ''
let tokenA = ''
let outputA = ''
let outputB = ''
let ingredientA = ''
let ingredientB = ''
let batchB = ''

function req(method: string, url: string, token: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function responseBody(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>
}

function params(id: string) {
  return { params: Promise.resolve({ id }) }
}

async function cleanup() {
  await sweepTestFixtures(db, [P])
}

async function createOutput(key: string, locationId: string): Promise<{ id: string; menuItemId: string }> {
  const menuId = `${P}menu-${key}-${RUN}`
  const categoryId = `${P}category-${key}-${RUN}`
  const menuItemId = `${P}menu-item-${key}-${RUN}`
  const itemId = `${P}output-${key}-${RUN}`
  await db.menu.create({ data: { id: menuId, name: `${P}Menu ${key}`, locationId } })
  await db.category.create({ data: { id: categoryId, name: `${P}Category ${key}`, menuId } })
  await db.menuItem.create({ data: { id: menuItemId, name: `${P}Dish ${key}`, price: 10, categoryId } })
  await db.inventoryItem.create({
    data: { id: itemId, name: `${P}Output ${key}`, unit: 'kg', quantity: 0, costPerUnit: 1, locationId, menuItemId },
  })
  return { id: itemId, menuItemId }
}

async function createIngredient(key: string, locationId: string, quantity = 10): Promise<string> {
  const id = `${P}ingredient-${key}-${RUN}`
  await db.inventoryItem.create({
    data: { id, name: `${P}Ingredient ${key}`, unit: 'kg', quantity, costPerUnit: 2, locationId },
  })
  return id
}

async function createBatch(key: string, locationId: string, outputItemId: string, inputItemId: string): Promise<{ id: string; lineId: string }> {
  const id = `${P}batch-${key}-${RUN}`
  const lineId = `${P}line-${key}-${RUN}`
  await db.batchPreparation.create({
    data: {
      id,
      locationId,
      status: 'DRAFT',
      outputItemId,
      outputQuantity: 2,
      outputUnit: 'kg',
      totalInputCost: 4,
      createdByName: `${P}seed`,
      BatchPreparationLine: {
        create: {
          id: lineId,
          inventoryItemId: inputItemId,
          itemName: `${P}Ingredient`,
          unit: 'kg',
          quantity: 2,
          costPerUnit: 2,
        },
      },
    },
  })
  return { id, lineId }
}

beforeAll(async () => {
  await cleanup()
  locA = `${P}loc-a-${RUN}`
  locB = `${P}loc-b-${RUN}`
  await db.location.create({ data: { id: locA, name: `${P}Location A`, code: `${P}A-${RUN}` } })
  await db.location.create({ data: { id: locB, name: `${P}Location B`, code: `${P}B-${RUN}` } })

  managerA = `${P}manager-a-${RUN}`
  const pinFields = employeePinFields(String(Date.now()).slice(-6), `${managerA}@test.local`)
  await db.employee.create({
    data: {
      id: managerA,
      name: `${P}Manager A`,
      email: `${managerA}@test.local`,
      role: 'manager',
      status: 'active',
      sessionVersion: 0,
      locationId: locA,
      pin: pinFields.pin,
      pinLookup: pinFields.pinLookup,
    },
  })
  tokenA = createToken({ sub: managerA, name: `${P}Manager A`, role: 'MANAGER', loc: locA, sv: 0 })

  const outA = await createOutput('a', locA)
  const outB = await createOutput('b', locB)
  outputA = outA.id
  outputB = outB.id
  ingredientA = await createIngredient('a', locA)
  ingredientB = await createIngredient('b', locB)

  await db.recipeItem.create({
    data: { id: `${P}recipe-a-${RUN}`, menuItemId: outA.menuItemId, inventoryItemId: ingredientA, quantityPerServing: 1, unit: 'kg' },
  })
  await db.recipeItem.create({
    data: { id: `${P}recipe-a-foreign-${RUN}`, menuItemId: outA.menuItemId, inventoryItemId: ingredientB, quantityPerServing: 0.5, unit: 'kg' },
  })
  await db.recipeItem.create({
    data: { id: `${P}recipe-b-${RUN}`, menuItemId: outB.menuItemId, inventoryItemId: ingredientB, quantityPerServing: 1, unit: 'kg' },
  })

  const foreignBatch = await createBatch('foreign', locB, outputB, ingredientB)
  batchB = foreignBatch.id
})

afterAll(cleanup)

describe('batch preparations — location scope and atomic completion', () => {
  test('GET list/BOM preview are scoped; foreign recipe ingredients are not exposed', async () => {
    const listRes = await batchesGET(req('GET', '/api/batch-preparations', tokenA))
    expect(listRes.status).toBe(200)
    const list = await responseBody(listRes)
    const candidates = list.candidates as Array<{ id: string }>
    const batches = list.batches as Array<{ id: string }>
    expect(candidates.some((row) => row.id === outputA)).toBe(true)
    expect(candidates.some((row) => row.id === outputB)).toBe(false)
    expect(batches.some((row) => row.id === batchB)).toBe(false)

    const foreignOutputRes = await batchesGET(req('GET', `/api/batch-preparations?bomFor=${outputB}`, tokenA))
    expect(foreignOutputRes.status).toBe(403)
    const foreignIngredientRes = await batchesGET(req('GET', `/api/batch-preparations?bomFor=${outputA}`, tokenA))
    expect(foreignIngredientRes.status).toBe(403)
  })

  test('POST rejects foreign output and a same-location output whose BOM consumes a foreign item', async () => {
    const foreignOutput = await batchesPOST(req('POST', '/api/batch-preparations', tokenA, { outputItemId: outputB, plannedQty: 1 }))
    expect(foreignOutput.status).toBe(403)
    const foreignIngredient = await batchesPOST(req('POST', '/api/batch-preparations', tokenA, { outputItemId: outputA, plannedQty: 1 }))
    expect(foreignIngredient.status).toBe(403)
    expect(await db.batchPreparation.count({ where: { locationId: locA, outputItemId: { in: [outputA, outputB] } } })).toBe(0)
  })

  test('PATCH complete of another location is denied without stock or state changes', async () => {
    const beforeInput = Number((await db.inventoryItem.findUnique({ where: { id: ingredientB } }))!.quantity)
    const beforeOutput = Number((await db.inventoryItem.findUnique({ where: { id: outputB } }))!.quantity)
    const res = await batchPATCH(req('PATCH', `/api/batch-preparations/${batchB}`, tokenA, { action: 'complete' }), params(batchB))
    expect(res.status).toBe(403)
    expect((await db.batchPreparation.findUnique({ where: { id: batchB } }))?.status).toBe('DRAFT')
    expect(Number((await db.inventoryItem.findUnique({ where: { id: ingredientB } }))!.quantity)).toBe(beforeInput)
    expect(Number((await db.inventoryItem.findUnique({ where: { id: outputB } }))!.quantity)).toBe(beforeOutput)
    expect(await db.stockTransaction.count({ where: { inventoryItemId: { in: [ingredientB, outputB] }, type: { in: ['BATCH_INPUT', 'BATCH_OUTPUT'] } } })).toBe(0)
  })

  test('complete allocates only FEFO lots in the preparation location and records the untracked remainder', async () => {
    const output = await createOutput('lot-scope', locA)
    const ingredient = await createIngredient('lot-scope', locA, 10)
    const preparation = await createBatch('lot-scope', locA, output.id, ingredient)
    const localLotId = `${P}lot-local-${RUN}`
    const foreignLotId = `${P}lot-foreign-${RUN}`
    await db.inventoryBatch.createMany({
      data: [
        {
          id: localLotId, inventoryItemId: ingredient, locationId: locA,
          lotNumber: `${P}LOT-LOCAL-${RUN}`, quantityInitial: 1, quantityRemaining: 1,
          unit: 'kg', status: 'ACTIVE', expiryDate: new Date(Date.now() + 10 * 86_400_000),
        },
        {
          id: foreignLotId, inventoryItemId: ingredient, locationId: locB,
          lotNumber: `${P}LOT-FOREIGN-${RUN}`, quantityInitial: 5, quantityRemaining: 5,
          unit: 'kg', status: 'ACTIVE', expiryDate: new Date(Date.now() + 2 * 86_400_000),
        },
      ],
    })

    const res = await batchPATCH(req('PATCH', `/api/batch-preparations/${preparation.id}`, tokenA, { action: 'complete' }), params(preparation.id))
    expect(res.status).toBe(200)

    const local = await db.inventoryBatch.findUnique({ where: { id: localLotId }, select: { quantityRemaining: true, status: true } })
    const foreign = await db.inventoryBatch.findUnique({ where: { id: foreignLotId }, select: { quantityRemaining: true, status: true } })
    expect(Number(local?.quantityRemaining)).toBe(0)
    expect(local?.status).toBe('EXHAUSTED')
    expect(Number(foreign?.quantityRemaining)).toBe(5)
    expect(foreign?.status).toBe('ACTIVE')

    const line = await db.batchPreparationLine.findFirst({ where: { preparationId: preparation.id } })
    expect(line?.inputStockTransactionId).toBeTruthy()
    const allocations = await db.stockBatchAllocation.findMany({ where: { stockTransactionId: line!.inputStockTransactionId! } })
    expect(allocations).toHaveLength(1)
    expect(allocations[0]?.batchId).toBe(localLotId)
    expect(Number(allocations[0]?.quantity)).toBe(1)
    const inputTx = await db.stockTransaction.findUnique({ where: { id: line!.inputStockTransactionId! }, select: { note: true } })
    expect(inputTx?.note).toContain('Serijska alokacija: 1 kg brez serije')
  })

  test('two simultaneous completes claim one DRAFT exactly once', async () => {
    const localBatch = await createBatch('race', locA, outputA, ingredientA)
    const [first, second] = await Promise.all([
      batchPATCH(req('PATCH', `/api/batch-preparations/${localBatch.id}`, tokenA, { action: 'complete' }), params(localBatch.id)),
      batchPATCH(req('PATCH', `/api/batch-preparations/${localBatch.id}`, tokenA, { action: 'complete' }), params(localBatch.id)),
    ])
    expect([first.status, second.status].sort()).toEqual([200, 409])
    expect((await db.batchPreparation.findUnique({ where: { id: localBatch.id } }))?.status).toBe('COMPLETED')
    expect(Number((await db.inventoryItem.findUnique({ where: { id: ingredientA } }))!.quantity)).toBe(8)
    expect(Number((await db.inventoryItem.findUnique({ where: { id: outputA } }))!.quantity)).toBe(2)
    expect(await db.stockTransaction.count({ where: { inventoryItemId: ingredientA, type: 'BATCH_INPUT' } })).toBe(1)
    expect(await db.stockTransaction.count({ where: { inventoryItemId: outputA, type: 'BATCH_OUTPUT' } })).toBe(1)
  })
})
