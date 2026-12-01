import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { createToken, employeePinFields } from '@/lib/auth'
import { db } from '@/lib/db'
import { sweepTestFixtures } from './helpers/fixture-sweep'
import { POST as tablesPOST } from '../src/app/api/tables/route'
import { PATCH as tablePATCH } from '../src/app/api/tables/[id]/route'

const PREFIX = 'audit-table-input-'
const RUN = Date.now().toString(36)
const LOCATION_ID = `${PREFIX}loc-${RUN}`
const EMPLOYEE_ID = `${PREFIX}admin-${RUN}`
const TABLE_ID = `${PREFIX}table-${RUN}`
const CONFLICT_TABLE_ID = `${PREFIX}conflict-table-${RUN}`

let token = ''

function req(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  await sweepTestFixtures(db, [PREFIX])
  await db.location.create({
    data: { id: LOCATION_ID, name: `${PREFIX}Location`, code: `ATI-${RUN}` },
  })
  const pin = employeePinFields(`7${String(Date.now()).slice(-7)}`, `${EMPLOYEE_ID}@test.local`)
  await db.employee.create({
    data: {
      id: EMPLOYEE_ID,
      name: `${PREFIX}Admin`,
      email: `${EMPLOYEE_ID}@test.local`,
      role: 'admin',
      status: 'active',
      sessionVersion: 0,
      locationId: LOCATION_ID,
      ...pin,
    },
  })
  token = createToken({ sub: EMPLOYEE_ID, name: `${PREFIX}Admin`, role: 'ADMIN', loc: LOCATION_ID, sv: 0 })
  await db.table.createMany({
    data: [
      { id: TABLE_ID, number: 1, capacity: 4, posX: 10, posY: 20, locationId: LOCATION_ID },
      { id: CONFLICT_TABLE_ID, number: 8, capacity: 2, posX: 30, posY: 40, locationId: LOCATION_ID },
    ],
  })
})

afterAll(async () => {
  await sweepTestFixtures(db, [PREFIX])
})

describe('Table API input validation', () => {
  test('POST rejects invalid numbers, capacities and coordinates with 400 before writing', async () => {
    const invalidBodies = [
      { number: 2.5 },
      { number: 0 },
      { number: 2_147_483_648 },
      { number: 2, seats: 0 },
      { number: 3, seats: -1 },
      { number: 4, seats: 31 },
      { number: 5, seats: 1.5 },
      { number: 6, posX: 'not-a-number' },
      { number: 7, posY: 'Infinity' },
    ]

    for (const body of invalidBodies) {
      const res = await tablesPOST(req('/api/tables', 'POST', { locationId: LOCATION_ID, ...body }))
      expect(res.status).toBe(400)
    }

    expect(await db.table.count({ where: { locationId: LOCATION_ID } })).toBe(2)
  })

  test('POST preserves defaults and accepts valid capacity/coordinates', async () => {
    const defaults = await tablesPOST(req('/api/tables', 'POST', { number: 2, locationId: LOCATION_ID }))
    expect(defaults.status).toBe(201)
    const defaultsBody = await defaults.json() as { table: { seats: number; number: number } }
    expect(defaultsBody.table.seats).toBe(4)
    expect(defaultsBody.table.number).toBe(2)
    const defaultTable = await db.table.findUnique({ where: { number_locationId: { number: 2, locationId: LOCATION_ID } } })
    expect(defaultTable?.capacity).toBe(4)
    expect(defaultTable?.posX).toBe(40)
    expect(defaultTable?.posY).toBe(40)

    const valid = await tablesPOST(req('/api/tables', 'POST', {
      number: 3, seats: 30, posX: 12.5, posY: 88.25, locationId: LOCATION_ID,
    }))
    expect(valid.status).toBe(201)
    const validBody = await valid.json() as { table: { number: number; seats: number; posX: number; posY: number } }
    expect(validBody.table.number).toBe(3)
    expect(validBody.table.seats).toBe(30)
    expect(validBody.table.posX).toBe(12.5)
    expect(validBody.table.posY).toBe(88.25)
    const validTable = await db.table.findUnique({ where: { number_locationId: { number: 3, locationId: LOCATION_ID } } })
    expect(validTable?.capacity).toBe(30)
    expect(validTable?.posX).toBe(12.5)
    expect(validTable?.posY).toBe(88.25)
  })

  test('duplicate table numbers keep the established 409 behavior on POST and PATCH', async () => {
    const post = await tablesPOST(req('/api/tables', 'POST', { number: 1, seats: 4, locationId: LOCATION_ID }))
    expect(post.status).toBe(409)

    const patch = await tablePATCH(
      req(`/api/tables/${CONFLICT_TABLE_ID}`, 'PATCH', { number: 1 }),
      { params: Promise.resolve({ id: CONFLICT_TABLE_ID }) },
    )
    expect(patch.status).toBe(409)
    const unchanged = await db.table.findUnique({ where: { id: CONFLICT_TABLE_ID } })
    expect(unchanged?.number).toBe(8)
  })

  test('PATCH uses the same integer/range checks and rejects non-finite coordinates', async () => {
    const invalidBodies = [
      { number: 2.5 },
      { number: 2_147_483_648 },
      { seats: 0 },
      { seats: 31 },
      { seats: 1.5 },
      { posX: 'not-a-number' },
      { posY: 'Infinity' },
    ]

    for (const body of invalidBodies) {
      const res = await tablePATCH(
        req(`/api/tables/${TABLE_ID}`, 'PATCH', body),
        { params: Promise.resolve({ id: TABLE_ID }) },
      )
      expect(res.status).toBe(400)
    }

    const unchanged = await db.table.findUnique({ where: { id: TABLE_ID } })
    expect(unchanged?.number).toBe(1)
    expect(unchanged?.capacity).toBe(4)
    expect(unchanged?.posX).toBe(10)
    expect(unchanged?.posY).toBe(20)
  })

  test('PATCH accepts valid boundary values and finite coordinates', async () => {
    const res = await tablePATCH(
      req(`/api/tables/${TABLE_ID}`, 'PATCH', { number: 2_147_483_647, seats: 1, posX: 0, posY: 0 }),
      { params: Promise.resolve({ id: TABLE_ID }) },
    )
    expect(res.status).toBe(200)

    const updated = await db.table.findUnique({ where: { id: TABLE_ID } })
    expect(updated?.number).toBe(2_147_483_647)
    expect(updated?.capacity).toBe(1)
    expect(updated?.posX).toBe(0)
    expect(updated?.posY).toBe(0)
  })
})
