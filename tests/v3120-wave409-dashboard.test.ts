/**
 * Val `409 wave / dashboard`:
 *   1. Strukturirani `ApiError` + `isConflictError` v `src/lib/client.ts` (ločeno od
 *      `isNetworkError` v `offline-queue.ts`, varno za ne-JSON odzive).
 *   2. Strežniške 409 varovalke na mizah (`POST /api/tables` duplikat + `P2002`,
 *      `PATCH` `P2002`/`P2025`, `DELETE` z aktivnim/zadržanim naročilom).
 *   3. Frontend obnova stanja ob 409 konfliktu (dashboard OrderSheet/plačilo/mize/
 *      rezervacije, handheld POS, finance-tab izmene).
 *   4. Popolna ožičitev `viewLoc` / `LocationFilterContext` + `locationParamScope`
 *      vseh preostalih dashboard poročil in kartic (`financial`, `food-cost`,
 *      `tempo`, `revenue-centers`, `exceptions`, `ai-insights`, `labor-forecast`,
 *      `export` + takojšen refetch `/api/reports/financial` in `/api/menus`).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { createToken, employeePinFields } from '@/lib/auth'
import { db } from '@/lib/db'
import { ApiError, api, isConflictError } from '@/lib/client'
import { isNetworkError } from '@/lib/offline-queue'
import { sweepTestFixtures } from './helpers/fixture-sweep'
import { GET as financialGET } from '../src/app/api/reports/financial/route'
import { GET as foodCostGET } from '../src/app/api/reports/food-cost/route'
import { GET as tempoGET } from '../src/app/api/reports/tempo/route'
import { GET as rcGET } from '../src/app/api/reports/revenue-centers/route'
import { GET as exceptionsGET } from '../src/app/api/reports/exceptions/route'
import { GET as aiGET } from '../src/app/api/reports/ai-insights/route'
import { GET as lfGET } from '../src/app/api/reports/labor-forecast/route'
import { GET as exportGET } from '../src/app/api/reports/export/route'
import { POST as tablesPOST } from '../src/app/api/tables/route'
import { DELETE as tableDELETE } from '../src/app/api/tables/[id]/route'

const root = join(import.meta.dir, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

const PREFIX = 'w409-'
const orgId = `${PREFIX}org`
const brandId = `${PREFIX}brand`
const propId = `${PREFIX}prop`
const locA = `${PREFIX}locA`
const locB = `${PREFIX}locB`
const empAdmin = `${PREFIX}admin`
const empMgrA = `${PREFIX}mgrA`
const catId = `${PREFIX}cat`
const menuId = `${PREFIX}menu`
const itemA = `${PREFIX}itemA`
const invA = `${PREFIX}invA`
const invB = `${PREFIX}invB`
const tblA1 = `${PREFIX}tblA1`
const tblB1 = `${PREFIX}tblB1`
const ordA = `${PREFIX}ordA`
const ordB = `${PREFIX}ordB`

let tokAdmin = ''
let tokMgrA = ''

function req(url: string, token: string, method = 'GET', body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const todayStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

beforeAll(async () => {
  await sweepTestFixtures(db, [PREFIX])

  const now = new Date()
  await db.organization.create({ data: { id: orgId, name: `${PREFIX}Org`, slug: `${PREFIX}org` } })
  await db.brand.create({ data: { id: brandId, name: `${PREFIX}Brand`, organizationId: orgId } })
  await db.property.create({ data: { id: propId, name: `${PREFIX}Prop`, brandId } })
  await db.location.createMany({
    data: [
      { id: locA, name: `${PREFIX}Ljubljana`, code: `${PREFIX}A`, propertyId: propId, isActive: true, timezone: 'Europe/Ljubljana' },
      { id: locB, name: `${PREFIX}Koper`, code: `${PREFIX}B`, propertyId: propId, isActive: true, timezone: 'Europe/Ljubljana' },
    ],
  })

  const dow = now.getDay()
  await db.openingHours.createMany({
    data: [
      { id: `${PREFIX}ohA`, locationId: locA, dayOfWeek: dow, openTime: '00:00', closeTime: '23:59', isClosed: false },
      { id: `${PREFIX}ohB`, locationId: locB, dayOfWeek: dow, openTime: '00:00', closeTime: '23:59', isClosed: false },
    ],
  })

  const adminPin = employeePinFields('9911', `${PREFIX}admin@test.local`)
  const mgrPin = employeePinFields('9912', `${PREFIX}mgra@test.local`)
  await db.employee.createMany({
    data: [
      { id: empAdmin, name: `${PREFIX}Admin`, email: `${PREFIX}admin@test.local`, role: 'ADMIN', locationId: locA, status: 'active', sessionVersion: 0, ...adminPin },
      { id: empMgrA, name: `${PREFIX}VodjaA`, email: `${PREFIX}mgra@test.local`, role: 'MANAGER', locationId: locA, status: 'active', sessionVersion: 0, ...mgrPin },
    ],
  })

  tokAdmin = createToken({ sub: empAdmin, name: `${PREFIX}Admin`, role: 'ADMIN', loc: locA, sv: 0 })
  tokMgrA = createToken({ sub: empMgrA, name: `${PREFIX}VodjaA`, role: 'MANAGER', loc: locA, sv: 0 })

  await db.table.createMany({
    data: [
      { id: tblA1, number: 901, capacity: 4, area: 'TerasaA', posX: 10, posY: 10, status: 'available', locationId: locA },
      { id: tblB1, number: 902, capacity: 4, area: 'KoperDvorana', posX: 20, posY: 20, status: 'available', locationId: locB },
    ],
  })

  await db.menu.create({ data: { id: menuId, name: `${PREFIX}Menu`, locationId: locA } })
  await db.category.create({ data: { id: catId, name: `${PREFIX}Kat`, sortOrder: 1, menuId } })
  await db.menuItem.create({ data: { id: itemA, name: `${PREFIX}Solata`, price: 12.5, vatRate: 9.5, categoryId: catId, isAvailable: true } })

  await db.inventoryItem.createMany({
    data: [
      { id: invA, name: `${PREFIX}ParadižnikA`, unit: 'kg', quantity: 10, minQuantity: 1, costPerUnit: 2, category: 'hrana', locationId: locA },
      { id: invB, name: `${PREFIX}RibaB`, unit: 'kg', quantity: 5, minQuantity: 1, costPerUnit: 8, category: 'hrana', locationId: locB },
    ],
  })

  await db.order.createMany({
    data: [
      {
        id: ordA, orderNumber: 909101, tableId: tblA1, employeeId: empMgrA, locationId: locA,
        type: 'dine-in', status: 'delivered', paymentStatus: 'paid',
        subtotal: 25, tax: 2.17, total: 25, tip: 0, discount: 0,
        createdAt: now, paidAt: now,
      },
      {
        id: ordB, orderNumber: 909102, tableId: tblB1, employeeId: empAdmin, locationId: locB,
        type: 'dine-in', status: 'delivered', paymentStatus: 'paid',
        subtotal: 60, tax: 5.21, total: 60, tip: 0, discount: 0,
        createdAt: now, paidAt: now,
      },
    ],
  })

  await db.receipt.createMany({
    data: [
      {
        id: `${PREFIX}recA`, receiptNumber: `${PREFIX}R-A-1`, orderId: ordA,
        businessName: `${PREFIX}Test`, businessAddress: 'Test 1', businessId: '1111', taxId: 'SI1111',
        total: 25, totalWithTip: 25, subtotal: 22.83, totalVat: 2.17,
        vatBreakdown: '{}', paymentMethod: 'cash', zoi: `${PREFIX}zoiA`, eor: `${PREFIX}eorA`, locationId: locA, createdAt: now,
      },
      {
        id: `${PREFIX}recB`, receiptNumber: `${PREFIX}R-B-1`, orderId: ordB,
        businessName: `${PREFIX}Test`, businessAddress: 'Test 2', businessId: '2222', taxId: 'SI2222',
        total: 60, totalWithTip: 60, subtotal: 54.79, totalVat: 5.21,
        vatBreakdown: '{}', paymentMethod: 'card', zoi: `${PREFIX}zoiB`, eor: `${PREFIX}eorB`, locationId: locB, createdAt: now,
      },
    ],
  })

  await db.auditLog.createMany({
    data: [
      {
        id: `${PREFIX}audA`, userId: empMgrA, action: 'DISCOUNT_APPLIED', entityType: 'Order', entityId: ordA,
        details: JSON.stringify({ amount: 3.5, name: `${PREFIX}PopustA` }), locationId: locA, timestamp: now,
      },
      {
        id: `${PREFIX}audB`, userId: empAdmin, action: 'DISCOUNT_APPLIED', entityType: 'Order', entityId: ordB,
        details: JSON.stringify({ amount: 9.0, name: `${PREFIX}PopustB` }), locationId: locB, timestamp: now,
      },
    ],
  })
})

afterAll(async () => {
  await sweepTestFixtures(db, [PREFIX])
})

describe('1. Klient ApiError + 409 razločevanje od offline napak', () => {
  test('api() ob 409 vrže ApiError s status, code in data; isConflictError = true, isNetworkError = false', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'Miza je zasedena.', code: 'TABLE_TIME_CONFLICT', overrideRequired: true }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    try {
      let caught: unknown
      try {
        await api('/api/tables/x', { method: 'PATCH', body: '{}' })
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(Error)
      expect(caught).toBeInstanceOf(ApiError)
      expect(isConflictError(caught)).toBe(true)
      expect(isNetworkError(caught)).toBe(false)
      const apiErr = caught as ApiError
      expect(apiErr.status).toBe(409)
      expect(apiErr.code).toBe('TABLE_TIME_CONFLICT')
      expect(apiErr.data).toEqual({ error: 'Miza je zasedena.', code: 'TABLE_TIME_CONFLICT', overrideRequired: true })
      expect(apiErr.message).toBe('Miza je zasedena.')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  test('api() ob ne-JSON napaki (502) ne pade na SyntaxError ampak vrže ApiError(502)', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('Bad Gateway', { status: 502 })) as unknown as typeof fetch
    try {
      let caught: unknown
      try {
        await api('/api/test')
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(ApiError)
      expect(isConflictError(caught)).toBe(false)
      expect(isNetworkError(caught)).toBe(false)
      expect((caught as ApiError).status).toBe(502)
      expect((caught as ApiError).message).toContain('502')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  test('api() ob ok=true z ne-JSON odzivom (npr. 200 HTML) ponovno vrže SyntaxError', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch
    try {
      let caught: unknown
      try {
        await api('/api/test')
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(SyntaxError)
      expect(caught).not.toBeInstanceOf(ApiError)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  test('api() ob 204 No Content brez JSON telesa ne vrže SyntaxError', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch
    try {
      const data = await api('/api/test')
      expect(data).toEqual({})
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe('2. Strežnik: 409 varovalke na /api/tables in /api/tables/[id]', () => {
  test('POST /api/tables vrne 409 ob podvojeni številki mize na isti lokaciji', async () => {
    const dupRes = await tablesPOST(req('/api/tables', tokAdmin, 'POST', { number: 901, seats: 4, locationId: locA }))
    expect(dupRes.status).toBe(409)
    const body = await dupRes.json()
    expect(String(body.error)).toContain('901')
  })

  test('DELETE /api/tables/[id] vrne 409, če ima miza aktivno ali zadržano naročilo, sicer 200 (neobstoječa 404)', async () => {
    const missing = await tableDELETE(req(`/api/tables/${PREFIX}missing`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: `${PREFIX}missing` }) })
    expect(missing.status).toBe(404)

    const tmpTableRes = await tablesPOST(req('/api/tables', tokAdmin, 'POST', { number: 998, seats: 2, locationId: locA }))
    expect(tmpTableRes.status).toBe(201)
    const tmpTableId = ((await tmpTableRes.json()) as { table: { id: string } }).table.id

    const activeOrdId = `${PREFIX}tmpOrd`
    await db.order.create({
      data: {
        id: activeOrdId, orderNumber: 909199, tableId: tmpTableId, employeeId: empMgrA, locationId: locA,
        type: 'dine-in', status: 'open', paymentStatus: 'unpaid', subtotal: 10, tax: 1, total: 10,
      },
    })

    const blocked = await tableDELETE(req(`/api/tables/${tmpTableId}`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: tmpTableId }) })
    expect(blocked.status).toBe(409)
    expect(await db.table.count({ where: { id: tmpTableId } })).toBe(1)

    await db.order.update({ where: { id: activeOrdId }, data: { status: 'cancelled', cancelledAt: new Date() } })
    const okDel = await tableDELETE(req(`/api/tables/${tmpTableId}`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: tmpTableId }) })
    expect(okDel.status).toBe(200)
    expect(await db.table.count({ where: { id: tmpTableId } })).toBe(0)
  })
})

describe('3. Dashboard val: lokacijski filter (?locationId=) za vseh 8 preostalih poročil (live SQLite)', () => {
  test('GET /api/reports/financial spoštuje ?locationId= + fail-closed na tuji lokaciji', async () => {
    const rAll = await financialGET(req('/api/reports/financial', tokAdmin))
    expect(rAll.status).toBe(200)
    const dAll = await rAll.json() as { today: { revenue: number; invoices: number } }
    expect(dAll.today.revenue).toBeGreaterThanOrEqual(85)

    const rA = await financialGET(req(`/api/reports/financial?locationId=${locA}`, tokAdmin))
    expect(rA.status).toBe(200)
    const dA = await rA.json() as { today: { revenue: number; invoices: number } }
    expect(dA.today.revenue).toBe(25)
    expect(dA.today.invoices).toBe(1)

    const rB = await financialGET(req(`/api/reports/financial?locationId=${locB}`, tokAdmin))
    expect(rB.status).toBe(200)
    const dB = await rB.json() as { today: { revenue: number; invoices: number } }
    expect(dB.today.revenue).toBe(60)

    const rForeign = await financialGET(req(`/api/reports/financial?locationId=${locB}`, tokMgrA))
    expect(rForeign.status).toBe(200)
    const dForeign = await rForeign.json() as { today: { revenue: number; invoices: number } }
    expect(dForeign.today.revenue).toBe(0)
    expect(dForeign.today.invoices).toBe(0)
  })

  test('GET /api/reports/food-cost spoštuje ?locationId= + fail-closed', async () => {
    const day = todayStr()
    const rA = await foodCostGET(req(`/api/reports/food-cost?from=${day}&to=${day}&locationId=${locA}`, tokAdmin))
    expect(rA.status).toBe(200)
    const dA = await rA.json() as { items: { inventoryItemId: string }[]; netSales: number }
    expect(dA.items.map((x) => x.inventoryItemId)).toEqual([invA])

    const rForeign = await foodCostGET(req(`/api/reports/food-cost?from=${day}&to=${day}&locationId=${locB}`, tokMgrA))
    expect(rForeign.status).toBe(200)
    const dForeign = await rForeign.json() as { items: unknown[]; netSales: number }
    expect(dForeign.items).toHaveLength(0)
    expect(dForeign.netSales).toBe(0)
  })

  test('GET /api/reports/tempo spoštuje ?locationId= + fail-closed', async () => {
    const rA = await tempoGET(req(`/api/reports/tempo?days=7&locationId=${locA}`, tokAdmin))
    expect(rA.status).toBe(200)
    const dA = await rA.json() as { tables: { label: string }[]; gaps: { stats: { orders: number } } }
    expect(dA.tables.map((x) => x.label)).toEqual(['Miza 901'])
    expect(dA.gaps.stats.orders).toBe(1)

    const rForeign = await tempoGET(req(`/api/reports/tempo?days=7&locationId=${locB}`, tokMgrA))
    expect(rForeign.status).toBe(200)
    const dForeign = await rForeign.json() as { tables: unknown[]; gaps: { stats: { orders: number } } }
    expect(dForeign.tables).toHaveLength(0)
    expect(dForeign.gaps.stats.orders).toBe(0)
  })

  test('GET /api/reports/revenue-centers spoštuje ?locationId= + fail-closed', async () => {
    const day = todayStr()
    const rA = await rcGET(req(`/api/reports/revenue-centers?from=${day}&to=${day}&locationId=${locA}`, tokAdmin))
    expect(rA.status).toBe(200)
    const dA = await rA.json() as { rows: { label: string | null; gross: number }[]; totals: { gross: number } }
    expect(dA.totals.gross).toBe(25)
    expect(dA.rows.some((r) => r.label === 'TerasaA')).toBe(true)
    expect(dA.rows.some((r) => r.label === 'KoperDvorana')).toBe(false)

    const rForeign = await rcGET(req(`/api/reports/revenue-centers?from=${day}&to=${day}&locationId=${locB}`, tokMgrA))
    expect(rForeign.status).toBe(200)
    const dForeign = await rForeign.json() as { totals: { gross: number; orders: number } }
    expect(dForeign.totals.orders).toBe(0)
    expect(dForeign.totals.gross).toBe(0)
  })

  test('GET /api/reports/exceptions spoštuje ?locationId= + fail-closed', async () => {
    const day = todayStr()
    const rA = await exceptionsGET(req(`/api/reports/exceptions?from=${day}&to=${day}&locationId=${locA}`, tokAdmin))
    expect(rA.status).toBe(200)
    const dA = await rA.json() as { rows: { entityId: string }[] }
    expect(dA.rows.map((r) => r.entityId)).toEqual([ordA])

    const rForeign = await exceptionsGET(req(`/api/reports/exceptions?from=${day}&to=${day}&locationId=${locB}`, tokMgrA))
    expect(rForeign.status).toBe(200)
    const dForeign = await rForeign.json() as { rows: unknown[] }
    expect(dForeign.rows).toHaveLength(0)
  })

  test('GET /api/reports/labor-forecast in /api/reports/ai-insights spoštujeta ?locationId= + fail-closed', async () => {
    const lfA = await lfGET(req(`/api/reports/labor-forecast?days=7&horizon=2&locationId=${locA}`, tokAdmin))
    expect(lfA.status).toBe(200)
    const dLfA = await lfA.json() as { counts: { orders: number } }
    expect(dLfA.counts.orders).toBe(1)

    const lfForeign = await lfGET(req(`/api/reports/labor-forecast?days=7&horizon=2&locationId=${locB}`, tokMgrA))
    expect(lfForeign.status).toBe(200)
    const dLfF = await lfForeign.json() as { counts: { orders: number } }
    expect(dLfF.counts.orders).toBe(0)

    const aiA = await aiGET(req(`/api/reports/ai-insights?days=7&locationId=${locA}`, tokAdmin))
    expect(aiA.status).toBe(200)
    const dAiA = await aiA.json() as { summary: { daysWithSales: number } }
    expect(dAiA.summary.daysWithSales).toBe(1)
    const aiF = await aiGET(req(`/api/reports/ai-insights?days=7&locationId=${locB}`, tokMgrA))
    expect(aiF.status).toBe(200)
    const dAiF = await aiF.json() as { summary: { daysWithSales: number } }
    expect(dAiF.summary.daysWithSales).toBe(0)
  })

  test('GET /api/reports/export (zz) spoštuje ?locationId= + fail-closed', async () => {
    const day = todayStr()
    const exA = await exportGET(req(`/api/reports/export?from=${day}&to=${day}&format=json&section=zz&locationId=${locA}`, tokAdmin))
    expect(exA.status).toBe(200)
    const dExA = await exA.json() as { grossSales: number; covers: number }
    expect(dExA.covers).toBe(1)
    expect(dExA.grossSales).toBe(25)

    const exForeign = await exportGET(req(`/api/reports/export?from=${day}&to=${day}&format=json&section=zz&locationId=${locB}`, tokMgrA))
    expect(exForeign.status).toBe(200)
    const dExF = await exForeign.json() as { grossSales: number; covers: number }
    expect(dExF.covers).toBe(0)
    expect(dExF.grossSales).toBe(0)
  })
})

describe('4. UI + API statični pini vala 409 / dashboard', () => {
  test('dashboard, handheld in finance-tab ob 409 konfliktu osvežijo stanje z isConflictError', () => {
    const dash = read('src/app/dashboard/page.tsx')
    expect(dash).toContain('isConflictError')
    expect(dash).toContain('refreshOrderConflict')
    expect(dash).toContain('refreshPayingConflict')
    expect(dash).toContain('orderSheetIdRef')
    expect(dash).toContain('payingOrderIdRef')
    expect(dash).toContain('/api/reports/financial${viewLocRef.current')
    expect(dash).toContain('/api/reports/financial${locQ}')

    const hh = read('src/app/handheld/page.tsx')
    expect(hh).toContain('isConflictError')
    expect(hh).toContain('await recoverBillConflict()')
    expect(hh).toContain('if (isConflictError(err)) void load(true)')

    const fin = read('src/components/tabs/finance-tab.tsx')
    expect(fin).toContain('isConflictError')
    expect(fin).toContain('if (isConflictError(err)) void onReload()')
  })

  test('vseh 7 preostalih poročilnih kartic uporablja useLocationFilter in pošilja locationId na vsakem klicu rute', () => {
    const checks: [string, string][] = [
      ['src/components/tabs/analitika-tab.tsx', '/api/reports/food-cost?from=${from}&to=${to}${locQ}'],
      ['src/components/tabs/analitika-tab.tsx', '/api/reports/food-cost?from=${from}&to=${to}&format=csv${locQ}'],
      ['src/components/tabs/analitika-tab.tsx', '/api/reports/tempo?days=${days}${locQ}'],
      ['src/components/tabs/revenue-centers-card.tsx', '/api/reports/revenue-centers?from=${props.from}&to=${props.to}${locQ}'],
      ['src/components/tabs/exceptions-card.tsx', '/api/reports/exceptions?from=${from}&to=${to}${locQ}'],
      ['src/components/tabs/exceptions-card.tsx', '/api/reports/exceptions?from=${from}&to=${to}&format=csv${locQ}'],
      ['src/components/tabs/ops-cards.tsx', '/api/reports/labor-forecast?days=28&horizon=7${locQ}'],
      ['src/components/tabs/ops-cards.tsx', 'historyDays=28&horizonDays=7${locQ}'],
      ['src/components/tabs/ops-cards.tsx', '/api/reports/ai-insights?days=28${locQ}'],
      ['src/components/tabs/backoffice-tab.tsx', '/api/reports/export?from=${from}&to=${to}&format=${fmt}&section=${section}${openQ}${locQ}'],
      ['src/components/tabs/backoffice-tab.tsx', '/api/reports/export?from=${from}&to=${to}&format=json&section=zz&open=${xzOpen ? \'1\' : \'0\'}${locQ}'],
    ]
    for (const [file, exactCall] of checks) {
      const src = read(file)
      expect(src, `${file} useLocationFilter`).toContain('useLocationFilter')
      expect(src, `${file} locQ`).toContain('const locQ = loc ? `&locationId=${encodeURIComponent(loc)}` : \'\'')
      expect(src, `${file} (${exactCall})`).toContain(exactCall)
    }
  })

  test('tables/route.ts in tables/[id]/route.ts vsebujeta P2002/P2025 in atomarno 409 zaščito', () => {
    const tPost = read('src/app/api/tables/route.ts')
    expect(tPost).toContain('409')
    expect(tPost).toContain('P2002')
    const tId = read('src/app/api/tables/[id]/route.ts')
    expect(tId).toContain('P2002')
    expect(tId).toContain('P2025')
    expect(tId).toContain('ORDER_ACTIVE_DB')
    expect(tId).toContain('deleteMany')
  })

  test('worklog vrh beleži Task ID vala in ohrani Prisma 7 pin v slice(0, 15000)', () => {
    const wl = read('worklog.md')
    expect(wl.slice(0, 15000)).toContain('Task ID: v1.312.0-409-dashboard-val')
    expect(wl.slice(0, 15000)).toContain('Task ID: v1.312.0-prisma7-nadgradnja-x')
  })
})
