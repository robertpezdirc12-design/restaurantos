/**
 * Issue #15 (P1, v1.105.0) — lot governance + sledljivost serij.
 *
 * Pokrito:
 *  A. ČISTA MATEMATIKA (lot-governance): klasifikacija batchBucket (recall >
 *     karantena > poteklo > odstranitev > izčrpano > brez roka > opozorilo > ok),
 *     validacija datuma (alert ≤ removal ≤ expiry), FEFO vrstni red
 *     (removalDate ?? expiryDate, nulls ZADNJI — dialekt-deterministično);
 *  B. FEFO VAROVALKE (deductStockForOrderTx): karantena/odpoklic/poteklo so
 *     IZKLJUČENI iz nove razknjižbe (količina blokirane serije se NE spremeni);
 *     legacy 'active' (male črke, receive pot ≤ v1.104) JE vključen;
 *     vrzel je VIDLJIVA v note (blokirane/potekle serije izrecno navedene);
 *     pre-DDL degradacija (cache=false → legacy where/select) NE podre prodaje;
 *  C. KARANTENA/ODPOKIC/SPROSTITEV (rute): hold z razlogom ≥10 → QUARANTINE +
 *     audit + hold sled; kratek razlog → 400; hold na RECALLED → 409;
 *     recall → RECALLED (terminalen) + supplierNotified; drugi recall → 409;
 *     release iz karantene z razlogom → ACTIVE + audit; release RECALLED → 409;
 *     release ACTIVE → 409; waiter (brez inventory.manage) → 403;
 *     manager druge lokacije → 403 (tenant izolacija);
 *  D. DATUMI (PATCH /batches): veljavni alert/removal → 200 + LOT_DATES_SET
 *     dogodek; napačen vrstni red → 400; waiter → 403;
 *  E. SEZNAMI (GET /batches?filter=): expired/quarantine/recalled/unknown/
 *     expiring klasifikacija + uporabne (brez blokiranih);
 *  F. SLEDTĽIVOST (GET /batches/[id]/trace): dokazane SALE alokacije →
 *     exposedOrders z jedmi; summary (prejeto = zaloga + dodeljeno − vračila);
 *     priprava = posredna (indirect); CSV izvoz (Content-Disposition + BOM);
 *     tuja lokacija → 403;
 *  G. LOT ALERT (cron pure): prvi opomnik, brez ponovitve istega dne, re-arm
 *     ob premiku alertDate v prihodnost;
 *  H. REGISTER: SCHEMA_MIGRATIONS vsebuje lot-governance (32 vnosov: register zrasel do v1.193.0) +
 *     i18n SL/HR opis; DDL ruta idempotentna (sqlite že ima stolpce →
 *     alreadyApplied) + manager (ni centralna vloga) → 403.
 *
 * Fiksture s predpono i15- (TEST_PREFIXES); naročila ročno zbrana.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { NextRequest } from 'next/server'
import { db } from '../src/lib/db'
import { sweepTestFixtures } from './helpers/fixture-sweep'
import { createToken, employeePinFields } from '../src/lib/auth'
import { nid, num, jparse, jstr } from '../src/lib/map'
import type { Prisma } from '@prisma/client'
import {
  batchBucket,
  validateLotDates,
  sortUsableFefo,
  isBlockedStatus,
  __setLotGovernanceCacheForTests,
  __resetLotGovernanceCacheForTests,
} from '../src/lib/lot-governance'
import { shouldSendLotAlert, lotAlertBody, lotAlertLocationId } from '../src/lib/lot-alert'
import { maybeNotifyLowStock, LOW_STOCK_STATE_MARKER } from '../src/lib/low-stock'
import { deductStockForOrderTx } from '../src/lib/inventory'
import { GET as batchesGET, PATCH as batchesPATCH } from '../src/app/api/inventory/batches/route'
import { POST as holdPOST } from '../src/app/api/inventory/batches/[id]/hold/route'
import { POST as recallPOST } from '../src/app/api/inventory/batches/[id]/recall/route'
import { POST as releasePOST } from '../src/app/api/inventory/batches/[id]/release/route'
import { GET as traceGET } from '../src/app/api/inventory/batches/[id]/trace/route'
import { POST as ddlPOST } from '../src/app/api/admin/migrate-lot-governance/route'
import { SCHEMA_MIGRATIONS } from '../src/lib/schema-migrations'
import { sl as slDict } from '../src/lib/i18n/sl'
import { hr as hrDict } from '../src/lib/i18n/hr'

const P = 'i15-'
const RUN = Date.now().toString(36)
const PIN_BASE = String(Date.now()).slice(-6)
const TS = Date.now()

type Tx = Prisma.TransactionClient

let locA = ''
let locB = ''
let mgrA = ''
let mgrB = ''
let waiterA = ''
let ownerA = ''
let tokA = ''
let tokB = ''
let tokWaiter = ''
let tokOwner = ''

let menuId = ''
let catId = ''
let miId = ''
let invItem = ''

const createdOrders: string[] = []
const createdBatches: string[] = []

function req(method: string, url: string, token: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function body(r: Response): Promise<Record<string, unknown>> {
  return (await r.json()) as Record<string, unknown>
}

/** Inject a competing write after the route's read but before its CAS transaction. */
async function withBatchChangeAfterRead<T>(id: string, change: () => Promise<void>, run: () => Promise<T>): Promise<T> {
  const delegate = db.inventoryBatch as unknown as { findUnique: (args: unknown) => Promise<unknown> }
  const originalFindUnique = delegate.findUnique.bind(db.inventoryBatch)
  let injected = false
  try {
    delegate.findUnique = async (args: unknown) => {
      const row = await originalFindUnique(args)
      const whereId = (args as { where?: { id?: string } } | null)?.where?.id
      if (!injected && whereId === id && row) {
        injected = true
        await change()
      }
      return row
    }
    return await run()
  } finally {
    delegate.findUnique = originalFindUnique
  }
}

async function seedEmployee(name: string, role: string, loc: string | null, seq: number): Promise<string> {
  const id = `${P}${name}-${RUN}`
  const pin = `${PIN_BASE}${seq}`
  const f = employeePinFields(pin, `${P}${name}-${RUN}@test.local`)
  await db.employee.create({
    data: {
      id, name: `${P}${name}`, email: `${P}${name}-${RUN}@test.local`,
      role, status: 'active', sessionVersion: 0, locationId: loc,
      pin: f.pin, pinLookup: f.pinLookup,
    },
  })
  return id
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) }
}

async function clearLowStockStateForTest(itemIds: string[]): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.integration.findFirst({
      where: { name: LOW_STOCK_STATE_MARKER, type: 'other' },
      select: { id: true, config: true },
    })
    if (!row) return
    const parsed = jparse<Record<string, string>>(row.config, {})
    const state = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {}
    for (const id of itemIds) delete state[id]
    const updated = await db.integration.updateMany({
      where: { id: row.id, name: LOW_STOCK_STATE_MARKER, type: 'other', config: row.config } as never,
      data: { config: jstr(state) },
    })
    if (updated.count === 1) return
  }
}

interface MkBatchOpts {
  qty: number
  locationId?: string | null
  expiryInDays?: number | null
  alertInDays?: number | null
  removalInDays?: number | null
  status?: string
  receivedOffsetMin?: number
  lot?: string
}

async function mkBatch(opts: MkBatchOpts) {
  const id = nid()
  createdBatches.push(id)
  return db.inventoryBatch.create({
    data: {
      id,
      inventoryItemId: invItem,
      locationId: opts.locationId === undefined ? locA : opts.locationId,
      lotNumber: opts.lot || `${P}lot-${id.slice(0, 8)}`,
      receivedAt: new Date(TS - (opts.receivedOffsetMin ?? 60) * 60_000),
      expiryDate: opts.expiryInDays === null || opts.expiryInDays === undefined ? null : new Date(TS + opts.expiryInDays * 86_400_000),
      alertDate: opts.alertInDays === null || opts.alertInDays === undefined ? null : new Date(TS + opts.alertInDays * 86_400_000),
      removalDate: opts.removalInDays === null || opts.removalInDays === undefined ? null : new Date(TS + opts.removalInDays * 86_400_000),
      quantityInitial: opts.qty,
      quantityRemaining: opts.qty,
      unit: 'kg',
      status: opts.status || 'ACTIVE',
    },
  })
}

/** skrajšana pot: naročilo z 1 postavko (receptura invItem × qty) + razknjižba */
async function sellAndDeduct(qty: number): Promise<{ orderId: string; res: Awaited<ReturnType<typeof deductStockForOrderTx>> }> {
  const orderId = nid()
  createdOrders.push(orderId)
  await db.order.create({
    data: { id: orderId, orderNumber: 860000 + Math.floor(Math.random() * 99999), locationId: locA, status: 'paid', paymentStatus: 'paid', type: 'takeaway' },
  })
  await db.orderItem.create({ data: { id: nid(), orderId, menuItemId: miId, quantity: Math.max(1, qty), price: 10, vatRate: 22, menuItemName: `${P}test jed` } })
  const res = await deductStockForOrderTx(db as unknown as Tx, orderId, null, 'test')
  return { orderId, res }
}

beforeAll(async () => {
  await sweepTestFixtures(db, [P])
  const la = await db.location.create({ data: { id: `${P}locA-${RUN}`, name: `${P}Ljubljana`, code: `I15A-${RUN.toUpperCase()}` } })
  const lb = await db.location.create({ data: { id: `${P}locB-${RUN}`, name: `${P}Maribor`, code: `I15B-${RUN.toUpperCase()}` } })
  locA = la.id
  locB = lb.id
  mgrA = await seedEmployee('mgrA', 'manager', locA, 1)
  mgrB = await seedEmployee('mgrB', 'manager', locB, 2)
  waiterA = await seedEmployee('waiterA', 'waiter', locA, 3)
  ownerA = await seedEmployee('ownerA', 'owner', locA, 4)
  tokA = createToken({ sub: mgrA, name: `${P}mgrA`, role: 'MANAGER', loc: locA, sv: 0 })
  tokB = createToken({ sub: mgrB, name: `${P}mgrB`, role: 'MANAGER', loc: locB, sv: 0 })
  tokWaiter = createToken({ sub: waiterA, name: `${P}waiterA`, role: 'WAITER', loc: locA, sv: 0 })
  tokOwner = createToken({ sub: ownerA, name: `${P}ownerA`, role: 'OWNER', loc: locA, sv: 0 })

  menuId = `${P}menu-${RUN}`
  catId = `${P}cat-${RUN}`
  miId = `${P}mi-${RUN}`
  invItem = `${P}inv-${RUN}`
  await db.menu.create({ data: { id: menuId, name: `${P}Meni`, locationId: locA } })
  await db.category.create({ data: { id: catId, name: `${P}Kategorija`, menuId } })
  await db.menuItem.create({ data: { id: miId, name: `${P}Test jed`, price: 10, categoryId: catId, vatRate: 22 } })
  await db.inventoryItem.create({ data: { id: invItem, name: `${P}Sestavina`, unit: 'kg', quantity: 0, costPerUnit: 2, locationId: locA } })
  await db.recipeItem.create({ data: { id: nid(), menuItemId: miId, inventoryItemId: invItem, quantityPerServing: 1, unit: 'kg', yieldPercent: 100 } })
})

afterAll(async () => {
  const testItems = await db.inventoryItem.findMany({ where: { name: { startsWith: P } }, select: { id: true } })
  const itemIds = testItems.map((item) => item.id)
  const testBatches = await db.inventoryBatch.findMany({
    where: {
      OR: [
        ...(createdBatches.length > 0 ? [{ id: { in: createdBatches } }] : []),
        { lotNumber: { startsWith: P } },
        ...(itemIds.length > 0 ? [{ inventoryItemId: { in: itemIds } }] : []),
      ],
    },
    select: { id: true },
  })
  const batchIds = testBatches.map((batch) => batch.id)

  // Remove transaction children before orders/items; deleting transactions cascades their batch allocations.
  const transactionFilters = [
    ...(itemIds.length > 0 ? [{ inventoryItemId: { in: itemIds } }] : []),
    ...(createdOrders.length > 0 ? [{ orderId: { in: createdOrders } }] : []),
  ]
  if (transactionFilters.length > 0) {
    await db.stockTransaction.deleteMany({ where: { OR: transactionFilters } }).catch(() => null)
  }
  if (batchIds.length > 0) {
    await db.stockBatchAllocation.deleteMany({ where: { batchId: { in: batchIds } } }).catch(() => null)
    await db.inventoryBatch.deleteMany({ where: { id: { in: batchIds } } }).catch(() => null)
  }
  for (const oid of createdOrders) {
    await db.orderItem.deleteMany({ where: { orderId: oid } }).catch(() => null)
    await db.order.deleteMany({ where: { id: oid } }).catch(() => null)
  }
  await sweepTestFixtures(db, [P])
})

/* ═══════════ A. čista matematika ═══════════ */

describe('A. lot-governance čista matematika', () => {
  it('batchBucket: recall premaga karanteno, karantena poteklost, poteklost odstranitev', () => {
    const now = new Date()
    const base = { quantityRemaining: 5 }
    expect(batchBucket({ ...base, status: 'RECALLED', expiryDate: null }, now)).toBe('recalled')
    expect(batchBucket({ ...base, status: 'QUARANTINE', expiryDate: null }, now)).toBe('quarantined')
    // karantena + poteklo → karantena (blokada je hujša od roka za odločanje)
    expect(batchBucket({ ...base, status: 'QUARANTINE', expiryDate: new Date(now.getTime() - 86_400_000) }, now)).toBe('quarantined')
    expect(batchBucket({ ...base, status: 'ACTIVE', expiryDate: new Date(now.getTime() - 86_400_000) }, now)).toBe('expired')
    expect(batchBucket({ ...base, status: 'ACTIVE', expiryDate: new Date(now.getTime() + 5 * 86_400_000), removalDate: new Date(now.getTime() - 1) }, now)).toBe('removal_due')
    expect(batchBucket({ ...base, status: 'ACTIVE', expiryDate: null }, now)).toBe('unknown_expiry')
    expect(batchBucket({ ...base, status: 'ACTIVE', expiryDate: new Date(now.getTime() + 5 * 86_400_000) }, now)).toBe('alert')
    expect(batchBucket({ ...base, status: 'ACTIVE', expiryDate: new Date(now.getTime() + 30 * 86_400_000) }, now)).toBe('ok')
    expect(batchBucket({ ...base, status: 'ACTIVE', expiryDate: new Date(now.getTime() + 30 * 86_400_000), alertDate: new Date(now.getTime() + 3 * 86_400_000) }, now)).toBe('ok')
    expect(batchBucket({ quantityRemaining: 0, status: 'ACTIVE', expiryDate: new Date(now.getTime() + 5 * 86_400_000) }, now)).toBe('exhausted')
  })

  it('isBlockedStatus: QUARANTINE/RECALLED (tudi male črke) blokirata; ACTIVE ne', () => {
    expect(isBlockedStatus('QUARANTINE')).toBe(true)
    expect(isBlockedStatus('RECALLED')).toBe(true)
    expect(isBlockedStatus('quarantine')).toBe(true)
    expect(isBlockedStatus('ACTIVE')).toBe(false)
    expect(isBlockedStatus(null)).toBe(false)
  })

  it('validateLotDates: alert ≤ removal ≤ expiry (vsaj dve izpolnjeni)', () => {
    const d = (days: number) => new Date(TS + days * 86_400_000)
    expect(validateLotDates({ alertDate: d(1), removalDate: d(2), expiryDate: d(3) }).ok).toBe(true)
    expect(validateLotDates({ alertDate: d(3), removalDate: d(2) }).ok).toBe(false)
    expect(validateLotDates({ alertDate: d(5), expiryDate: d(3) }).ok).toBe(false)
    expect(validateLotDates({ removalDate: d(5), expiryDate: d(3) }).ok).toBe(false)
    expect(validateLotDates({ alertDate: null, removalDate: null, expiryDate: null }).ok).toBe(true)
    expect(validateLotDates({ alertDate: d(2), removalDate: d(2), expiryDate: d(2) }).ok).toBe(true)
  })

  it('sortUsableFefo: removalDate ?? expiryDate; NULL rok zadnji; receivedAt odloča izenačena', () => {
    const mk = (id: string, exp: number | null, rem: number | null, recMin: number) => ({
      id,
      expiryDate: exp === null ? null : new Date(TS + exp * 86_400_000),
      removalDate: rem === null ? null : new Date(TS + rem * 86_400_000),
      receivedAt: new Date(TS - recMin * 60_000),
    })
    const sorted = sortUsableFefo([
      mk('null', null, null, 30),
      mk('late', 10, null, 30),
      mk('removal-first', 10, 2, 30),
      mk('early', 3, null, 30),
      mk('early-old', 3, null, 90), // isti rok, starejši sprejem → prej
    ])
    expect(sorted.map((s) => s.id)).toEqual(['removal-first', 'early-old', 'early', 'late', 'null'])
  })
})

/* ═══════════ B. FEFO varovalke ═══════════ */

describe('B. FEFO varovalke (deductStockForOrderTx)', () => {
  it('karantena: blokirana serija IZKLJUČENA iz razknjižbe — količina nespremenjena, vrzel vidna v note', async () => {
    __setLotGovernanceCacheForTests(true)
    const blocked = await mkBatch({ qty: 10, expiryInDays: 30, status: 'QUARANTINE' })
    const usable = await mkBatch({ qty: 1, expiryInDays: 5 })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 11 } })
    const { res } = await sellAndDeduct(5)
    expect(res.deducted).toBe(true)
    // količina agregata pada (11 → 6)...
    const inv = await db.inventoryItem.findUnique({ where: { id: invItem }, select: { quantity: true } })
    expect(num(inv?.quantity)).toBe(6)
    // ...BLOKIRANA serija se NI spremenila
    const b = await db.inventoryBatch.findUnique({ where: { id: blocked.id }, select: { quantityRemaining: true, status: true } })
    expect(num(b?.quantityRemaining)).toBe(10)
    expect(b?.status).toBe('QUARANTINE')
    // uporabna serija je pokrila 1 kg od 5 (izčrpala se je)
    const u = await db.inventoryBatch.findUnique({ where: { id: usable.id }, select: { quantityRemaining: true, status: true } })
    expect(num(u?.quantityRemaining)).toBe(0)
    expect(u?.status).toBe('EXHAUSTED')
    // vrzel vidna v note SALE transakcije
    const sale = await db.stockTransaction.findFirst({ where: { orderId: createdOrders.at(-1), type: 'SALE' }, select: { note: true } })
    expect(sale?.note || '').toContain('blokirane serije')
    expect(sale?.note || '').toContain('10 kg')
  })

  it('odpoklic (RECALLED): izključen enako kot karantena', async () => {
    const recalled = await mkBatch({ qty: 4, expiryInDays: 30, status: 'RECALLED' })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 4 } })
    const { res } = await sellAndDeduct(1)
    expect(res.deducted).toBe(true)
    const b = await db.inventoryBatch.findUnique({ where: { id: recalled.id }, select: { quantityRemaining: true } })
    expect(num(b?.quantityRemaining)).toBe(4)
    // BREZ uporabne serije: odjem je "brez serije" — vrzel je v note
    const sale = await db.stockTransaction.findFirst({ where: { orderId: createdOrders.at(-1), type: 'SALE' }, select: { note: true } })
    expect(sale?.note || '').toContain('blokirane serije')
    const allocs = await db.stockBatchAllocation.findMany({ where: { batchId: recalled.id } })
    expect(allocs.length).toBe(0)
  })

  it('potekla serija: izključena iz FEFO (ne "najprej"!) — uporabna serija pokrije, vrzel vidna', async () => {
    const expired = await mkBatch({ qty: 8, expiryInDays: -2 })
    const usable = await mkBatch({ qty: 2, expiryInDays: 9 })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 10 } })
    await sellAndDeduct(4)
    const e = await db.inventoryBatch.findUnique({ where: { id: expired.id }, select: { quantityRemaining: true } })
    const u = await db.inventoryBatch.findUnique({ where: { id: usable.id }, select: { quantityRemaining: true } })
    expect(num(e?.quantityRemaining)).toBe(8)
    expect(num(u?.quantityRemaining)).toBe(0)
    const sale = await db.stockTransaction.findFirst({ where: { orderId: createdOrders.at(-1), type: 'SALE' }, select: { note: true } })
    expect(sale?.note || '').toContain('potekle serije')
    expect(sale?.note || '').toContain('8 kg')
  })

  it('removalDate pretekel: serija ni več razpoložljiva (odstranitev pred rokom)', async () => {
    const removed = await mkBatch({ qty: 6, expiryInDays: 30, removalInDays: -1 })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 6 } })
    await sellAndDeduct(1)
    const b = await db.inventoryBatch.findUnique({ where: { id: removed.id }, select: { quantityRemaining: true } })
    expect(num(b?.quantityRemaining)).toBe(6)
  })

  it("legacy 'active' (male črke, receive pot ≤ v1.104): JE vključen v FEFO", async () => {
    const legacy = await mkBatch({ qty: 5, expiryInDays: 20, status: 'active' })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 5 } })
    await sellAndDeduct(1)
    const b = await db.inventoryBatch.findUnique({ where: { id: legacy.id }, select: { quantityRemaining: true } })
    expect(num(b?.quantityRemaining)).toBe(4)
    const allocs = await db.stockBatchAllocation.findMany({ where: { batchId: legacy.id } })
    expect(allocs.length).toBe(1)
    expect(num(allocs[0].quantity)).toBe(1)
  })

  it('brez roka (null): uporabna, a FEFO ZADNJA (za datiranimi serijami)', async () => {
    const noDate = await mkBatch({ qty: 3, expiryInDays: null, receivedOffsetMin: 30 })
    const dated = await mkBatch({ qty: 9, expiryInDays: 15, receivedOffsetMin: 90 })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 12 } })
    await sellAndDeduct(2)
    const n = await db.inventoryBatch.findUnique({ where: { id: noDate.id }, select: { quantityRemaining: true } })
    const d = await db.inventoryBatch.findUnique({ where: { id: dated.id }, select: { quantityRemaining: true } })
    expect(num(n?.quantityRemaining)).toBe(3) // nedotaknjena — datirana je šla prva
    expect(num(d?.quantityRemaining)).toBe(7)
  })

  it('pre-DDL degradacija (cache=false → legacy where/select): prodaja NE pade na šemo', async () => {
    __setLotGovernanceCacheForTests(false)
    try {
      const usable = await mkBatch({ qty: 3, expiryInDays: 12 })
      await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 3 } })
      const { res } = await sellAndDeduct(1)
      expect(res.deducted).toBe(true)
      const b = await db.inventoryBatch.findUnique({ where: { id: usable.id }, select: { quantityRemaining: true } })
      expect(num(b?.quantityRemaining)).toBe(2)
      const allocs = await db.stockBatchAllocation.findMany({ where: { batchId: usable.id } })
      expect(allocs.length).toBe(1)
    } finally {
      __resetLotGovernanceCacheForTests()
    }
  })
})

/* ═══════════ C. karantena / odpoklic / sprostitev ═══════════ */

describe('C. hold / recall / release rute', () => {
  it('hold: veljaven razlog → QUARANTINE + audit + hold sled', async () => {
    const b = await mkBatch({ qty: 7, expiryInDays: 40 })
    const r = await holdPOST(req('POST', `/api/inventory/batches/${b.id}/hold`, tokA, { reason: 'Sum na kontaminacijo salonele' }), params(b.id))
    expect(r.status).toBe(200)
    const j = await body(r)
    expect(j.status).toBe('QUARANTINE')
    const after = await db.inventoryBatch.findUnique({ where: { id: b.id } })
    expect(after?.status).toBe('QUARANTINE')
    expect(after?.holdReason).toContain('kontaminacijo')
    expect(after?.holdAt).toBeTruthy()
    expect(after?.holdById).toBe(mgrA)
    const audit = await db.auditLog.findFirst({ where: { action: 'BATCH_QUARANTINED', entityId: b.id } })
    expect(audit).toBeTruthy()
    const ev = await db.eventLog.findFirst({ where: { type: 'LOT_BLOCKED', entityId: b.id } })
    expect(ev).toBeTruthy()
  })

  it('hold ne spremeni izčrpane serije v karanteno; sprostitev prazne karantene vrne EXHAUSTED', async () => {
    const exhausted = await mkBatch({ qty: 0, status: 'EXHAUSTED' })
    const held = await holdPOST(req('POST', `/api/inventory/batches/${exhausted.id}/hold`, tokA, { reason: 'Pregled izčrpane serije brez preostanka' }), params(exhausted.id))
    expect(held.status).toBe(200)
    expect((await body(held)).status).toBe('EXHAUSTED')
    const heldRow = await db.inventoryBatch.findUnique({ where: { id: exhausted.id } })
    expect(heldRow?.status).toBe('EXHAUSTED')
    expect(heldRow?.holdAt).toBeTruthy() // evidenca blokade se vseeno ohrani

    const emptyQuarantine = await mkBatch({ qty: 0, status: 'QUARANTINE' })
    const reHeld = await holdPOST(req('POST', `/api/inventory/batches/${emptyQuarantine.id}/hold`, tokA, { reason: 'Ponovni pregled prazne karantenske serije' }), params(emptyQuarantine.id))
    expect(reHeld.status).toBe(200)
    expect((await body(reHeld)).status).toBe('QUARANTINE')
    const released = await releasePOST(req('POST', `/api/inventory/batches/${emptyQuarantine.id}/release`, tokA, { note: 'Pregled zaključen, lot je prazen' }), params(emptyQuarantine.id))
    expect(released.status).toBe(200)
    expect((await body(released)).status).toBe('EXHAUSTED')
    const releasedRow = await db.inventoryBatch.findUnique({ where: { id: emptyQuarantine.id } })
    expect(releasedRow?.status).toBe('EXHAUSTED')
  })

  it('hold: kratek razlog → 400; neavtoriziran (waiter) → 403', async () => {
    const b = await mkBatch({ qty: 2, expiryInDays: 40 })
    const r1 = await holdPOST(req('POST', `/api/inventory/batches/${b.id}/hold`, tokA, { reason: 'kratko' }), params(b.id))
    expect(r1.status).toBe(400)
    const r2 = await holdPOST(req('POST', `/api/inventory/batches/${b.id}/hold`, tokWaiter, { reason: 'Zadosti dolg razlog za test' }), params(b.id))
    expect(r2.status).toBe(403)
  })

  it('hold: tuja lokacija → 403; hold na RECALLED → 409', async () => {
    const b = await mkBatch({ qty: 2, expiryInDays: 40 })
    const r1 = await holdPOST(req('POST', `/api/inventory/batches/${b.id}/hold`, tokB, { reason: 'Tuji upravljalec poskuša blokado' }), params(b.id))
    expect(r1.status).toBe(403)
    const rc = await mkBatch({ qty: 2, expiryInDays: 40, status: 'RECALLED' })
    const r2 = await holdPOST(req('POST', `/api/inventory/batches/${rc.id}/hold`, tokA, { reason: 'Karantena po odpoklicu ni mogoča' }), params(rc.id))
    expect(r2.status).toBe(409)
  })

  it('legacy lot brez locationId podeduje lokacijo artikla za vse governance poti', async () => {
    const b = await mkBatch({ qty: 2, locationId: null })
    const hold = await holdPOST(req('POST', `/api/inventory/batches/${b.id}/hold`, tokB, { reason: 'Tuji upravljalec poskuša legacy blokado' }), params(b.id))
    const recall = await recallPOST(req('POST', `/api/inventory/batches/${b.id}/recall`, tokB, { reason: 'Tuji upravljalec odpoklica legacy lot', supplierNotified: true }), params(b.id))
    const trace = await traceGET(req('GET', `/api/inventory/batches/${b.id}/trace`, tokB), params(b.id))
    const dates = await batchesPATCH(req('PATCH', '/api/inventory/batches', tokB, { id: b.id }))
    expect([hold.status, recall.status, trace.status, dates.status]).toEqual([403, 403, 403, 403])
    const after = await db.inventoryBatch.findUnique({ where: { id: b.id } })
    expect(after?.status).toBe('ACTIVE')
    expect(after?.holdAt).toBeNull()

    const quarantined = await mkBatch({ qty: 2, locationId: null, status: 'QUARANTINE' })
    const release = await releasePOST(req('POST', `/api/inventory/batches/${quarantined.id}/release`, tokB, { note: 'Tuji upravljalec sprošča legacy lot' }), params(quarantined.id))
    expect(release.status).toBe(403)
    const stillQuarantined = await db.inventoryBatch.findUnique({ where: { id: quarantined.id }, select: { status: true } })
    expect(stillQuarantined?.status).toBe('QUARANTINE')
  })

  it('hold, release in recall zavrnejo zastarele CAS-prehode in ne prepišejo sočasnega statusa', async () => {
    const holdTarget = await mkBatch({ qty: 4 })
    let holdRaceInjected = false
    const holdRace = await withBatchChangeAfterRead(
      holdTarget.id,
      async () => {
        holdRaceInjected = true
        await db.inventoryBatch.update({
          where: { id: holdTarget.id },
          data: { status: 'RECALLED', holdReason: 'ODPOKlic: sočasni upravljalec', holdAt: new Date(), holdById: mgrB, holdRef: 'RACE-HOLD' },
        })
      },
      () => holdPOST(req('POST', `/api/inventory/batches/${holdTarget.id}/hold`, tokA, { reason: 'Zastarela blokada ne sme prepisati odpoklica' }), params(holdTarget.id)),
    )
    expect(holdRaceInjected).toBe(true)
    expect(holdRace.status).toBe(409)
    const heldRaceRow = await db.inventoryBatch.findUnique({ where: { id: holdTarget.id } })
    expect(heldRaceRow?.status).toBe('RECALLED')
    expect(heldRaceRow?.holdRef).toBe('RACE-HOLD')
    expect(await db.auditLog.count({ where: { action: 'BATCH_QUARANTINED', entityId: holdTarget.id } })).toBe(0)

    const releaseTarget = await mkBatch({ qty: 4, status: 'QUARANTINE' })
    await db.inventoryBatch.update({ where: { id: releaseTarget.id }, data: { holdReason: 'Prvotni razlog karantene', holdAt: new Date(), holdById: mgrA } })
    const releaseRace = await withBatchChangeAfterRead(
      releaseTarget.id,
      async () => {
        await db.inventoryBatch.update({
          where: { id: releaseTarget.id },
          data: { status: 'RECALLED', holdReason: 'ODPOKlic: prevlada nad sprostitvijo', holdAt: new Date(), holdById: mgrB, holdRef: 'RACE-RELEASE' },
        })
      },
      () => releasePOST(req('POST', `/api/inventory/batches/${releaseTarget.id}/release`, tokA, { note: 'Zastarela sprostitev ne sme odstraniti odpoklica' }), params(releaseTarget.id)),
    )
    expect(releaseRace.status).toBe(409)
    const releasedRaceRow = await db.inventoryBatch.findUnique({ where: { id: releaseTarget.id } })
    expect(releasedRaceRow?.status).toBe('RECALLED')
    expect(releasedRaceRow?.releaseAt).toBeNull()
    expect(await db.auditLog.count({ where: { action: 'BATCH_RELEASED', entityId: releaseTarget.id } })).toBe(0)

    const recallTarget = await mkBatch({ qty: 4 })
    const recallRace = await withBatchChangeAfterRead(
      recallTarget.id,
      async () => {
        await db.inventoryBatch.update({
          where: { id: recallTarget.id },
          data: { status: 'QUARANTINE', holdReason: 'Sočasna karantena', holdAt: new Date(), holdById: mgrB, holdRef: 'RACE-RECALL' },
        })
      },
      () => recallPOST(req('POST', `/api/inventory/batches/${recallTarget.id}/recall`, tokA, { reason: 'Zastarel odpoklic ne sme prepisati karantene', supplierNotified: true }), params(recallTarget.id)),
    )
    expect(recallRace.status).toBe(409)
    const recalledRaceRow = await db.inventoryBatch.findUnique({ where: { id: recallTarget.id } })
    expect(recalledRaceRow?.status).toBe('QUARANTINE')
    expect(recalledRaceRow?.holdRef).toBe('RACE-RECALL')
    expect(await db.auditLog.count({ where: { action: 'BATCH_RECALLED', entityId: recallTarget.id } })).toBe(0)
  })

  it('lokacijsko neskladje zavrne prehod; CAS ujame premik artikla po branju', async () => {
    const mismatch = await mkBatch({ qty: 3 })
    await db.inventoryItem.update({ where: { id: invItem }, data: { locationId: locB } })
    try {
      const denied = await holdPOST(req('POST', `/api/inventory/batches/${mismatch.id}/hold`, tokA, { reason: 'Serija in artikel kažeta različni lokaciji' }), params(mismatch.id))
      expect(denied.status).toBe(409)
      const unchanged = await db.inventoryBatch.findUnique({ where: { id: mismatch.id }, select: { status: true } })
      expect(unchanged?.status).toBe('ACTIVE')
    } finally {
      await db.inventoryItem.update({ where: { id: invItem }, data: { locationId: locA } })
    }

    const moved = await mkBatch({ qty: 3 })
    let locationRaceInjected = false
    const movedRace = await withBatchChangeAfterRead(
      moved.id,
      async () => {
        locationRaceInjected = true
        await db.inventoryItem.update({ where: { id: invItem }, data: { locationId: locB } })
      },
      () => holdPOST(req('POST', `/api/inventory/batches/${moved.id}/hold`, tokA, { reason: 'Artikli premik po branju mora ustaviti prehod' }), params(moved.id)),
    )
    try {
      expect(locationRaceInjected).toBe(true)
      expect(movedRace.status).toBe(409)
      const unchanged = await db.inventoryBatch.findUnique({ where: { id: moved.id }, select: { status: true } })
      expect(unchanged?.status).toBe('ACTIVE')
    } finally {
      await db.inventoryItem.update({ where: { id: invItem }, data: { locationId: locA } })
    }
  })

  it('recall: veljaven → RECALLED (terminalen) + audit + supplierNotified', async () => {
    const b = await mkBatch({ qty: 5, expiryInDays: 40 })
    const r = await recallPOST(req('POST', `/api/inventory/batches/${b.id}/recall`, tokA, { reason: 'Obvestilo dobavitelja o salmoneli', supplierNotified: true, ref: 'ODP-2026-001' }), params(b.id))
    expect(r.status).toBe(200)
    const after = await db.inventoryBatch.findUnique({ where: { id: b.id } })
    expect(after?.status).toBe('RECALLED')
    expect(after?.holdReason).toContain('ODPOKlic')
    expect(after?.holdRef).toBe('ODP-2026-001')
    const audit = await db.auditLog.findFirst({ where: { action: 'BATCH_RECALLED', entityId: b.id } })
    expect(audit).toBeTruthy()
    expect(String(audit?.details)).toContain('"supplierNotified":true')
    // drugi recall → 409 (terminalen)
    const r2 = await recallPOST(req('POST', `/api/inventory/batches/${b.id}/recall`, tokA, { reason: 'Ponoven poskus odpoklica iste serije' }), params(b.id))
    expect(r2.status).toBe(409)
  })

  it('release: QUARANTINE → ACTIVE z razlogom + audit; kratek → 400; RECALLED → 409; ACTIVE → 409', async () => {
    const q = await mkBatch({ qty: 5, expiryInDays: 40 })
    await holdPOST(req('POST', `/api/inventory/batches/${q.id}/hold`, tokA, { reason: 'Začasna blokada za pregled vzorca' }), params(q.id))
    const r = await releasePOST(req('POST', `/api/inventory/batches/${q.id}/release`, tokA, { note: 'Laboratorijska analiza negativna, sprostitev' }), params(q.id))
    expect(r.status).toBe(200)
    const after = await db.inventoryBatch.findUnique({ where: { id: q.id } })
    expect(after?.status).toBe('ACTIVE')
    expect(after?.releaseNote).toContain('negativna')
    expect(after?.releaseById).toBe(mgrA)
    const audit = await db.auditLog.findFirst({ where: { action: 'BATCH_RELEASED', entityId: q.id } })
    expect(audit).toBeTruthy()

    // kratek note → 400
    const q2 = await mkBatch({ qty: 1, expiryInDays: 40 })
    await holdPOST(req('POST', `/api/inventory/batches/${q2.id}/hold`, tokA, { reason: 'Druga začasna blokada serije' }), params(q2.id))
    const rShort = await releasePOST(req('POST', `/api/inventory/batches/${q2.id}/release`, tokA, { note: 'kratko' }), params(q2.id))
    expect(rShort.status).toBe(400)

    // release RECALLED → 409 (terminalen)
    const rc = await mkBatch({ qty: 1, expiryInDays: 40, status: 'RECALLED' })
    const rRec = await releasePOST(req('POST', `/api/inventory/batches/${rc.id}/release`, tokA, { note: 'Poskus sprostitve odpoklicane serije' }), params(rc.id))
    expect(rRec.status).toBe(409)

    // release ACTIVE (brez karantene) → 409
    const ok = await mkBatch({ qty: 1, expiryInDays: 40 })
    const rActive = await releasePOST(req('POST', `/api/inventory/batches/${ok.id}/release`, tokA, { note: 'Ni karantene za sprostiti' }), params(ok.id))
    expect(rActive.status).toBe(409)

    // waiter → 403
    const q3 = await mkBatch({ qty: 1, expiryInDays: 40 })
    await holdPOST(req('POST', `/api/inventory/batches/${q3.id}/hold`, tokA, { reason: 'Tretja blokada za test pravic' }), params(q3.id))
    const rWaiter = await releasePOST(req('POST', `/api/inventory/batches/${q3.id}/release`, tokWaiter, { note: 'Natakar poskuša sprostiti serijo' }), params(q3.id))
    expect(rWaiter.status).toBe(403)
  })
})

/* ═══════════ D. datumi (PATCH) ═══════════ */

describe('D. PATCH /api/inventory/batches (datumi)', () => {
  it('veljavni alert/removal → 200 + LOT_DATES_SET dogodek', async () => {
    const b = await mkBatch({ qty: 3, expiryInDays: 30 })
    const alert = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const removal = new Date(Date.now() + 10 * 86_400_000).toISOString()
    const r = await batchesPATCH(req('PATCH', '/api/inventory/batches', tokA, { id: b.id, alertDate: alert, removalDate: removal }))
    expect(r.status).toBe(200)
    const j = await body(r)
    expect(j.alertDate).toBeTruthy()
    const after = await db.inventoryBatch.findUnique({ where: { id: b.id } })
    expect(after?.alertDate).toBeTruthy()
    expect(after?.removalDate).toBeTruthy()
    const ev = await db.eventLog.findFirst({ where: { type: 'LOT_DATES_SET', entityId: b.id } })
    expect(ev).toBeTruthy()
  })

  it('napačen vrstni red (alert > expiry) → 400; waiter → 403', async () => {
    const b = await mkBatch({ qty: 3, expiryInDays: 5 })
    const bad = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const r = await batchesPATCH(req('PATCH', '/api/inventory/batches', tokA, { id: b.id, alertDate: bad }))
    expect(r.status).toBe(400)
    const r2 = await batchesPATCH(req('PATCH', '/api/inventory/batches', tokWaiter, { id: b.id }))
    expect(r2.status).toBe(403)
  })
})

/* ═══════════ E. seznami (GET filter) ═══════════ */

describe('E. GET /api/inventory/batches?filter=', () => {
  it('filter=expired pokaze preteclo; quarantine/recalled/unknown/expiring klasificirajo', async () => {
    const expired = await mkBatch({ qty: 2, expiryInDays: -3, lot: `${P}F-EXPIRED-${RUN}` })
    const quar = await mkBatch({ qty: 2, expiryInDays: 40, status: 'QUARANTINE', lot: `${P}F-QUAR-${RUN}` })
    const rec = await mkBatch({ qty: 2, expiryInDays: 40, status: 'RECALLED', lot: `${P}F-REC-${RUN}` })
    const unknown = await mkBatch({ qty: 2, expiryInDays: null, lot: `${P}F-UNK-${RUN}` })
    const soon = await mkBatch({ qty: 2, expiryInDays: 4, lot: `${P}F-SOON-${RUN}` })

    const g = async (f: string) => {
      const r = await batchesGET(req('GET', `/api/inventory/batches?filter=${f}&take=200`, tokA))
      const j = await body(r)
      return (j.batches as { id: string }[]).map((b) => b.id)
    }
    const expiredList = await g('expired')
    expect(expiredList).toContain(expired.id)
    expect(expiredList).not.toContain(soon.id)
    expect((await g('quarantine'))).toContain(quar.id)
    expect((await g('recalled'))).toContain(rec.id)
    expect((await g('unknown'))).toContain(unknown.id)
    const expiring = await g('expiring')
    expect(expiring).toContain(soon.id)
    // uporabne (default): brez blokiranih in pretečenih
    const usable = await g('usable')
    expect(usable).not.toContain(expired.id)
    expect(usable).not.toContain(quar.id)
    expect(usable).not.toContain(rec.id)
    expect(usable).toContain(soon.id)
    expect(usable).toContain(unknown.id)
  })

  it('manager druge lokacije ne vidi serij lokacije A', async () => {
    const b = await mkBatch({ qty: 2, expiryInDays: 10 })
    const r = await batchesGET(req('GET', `/api/inventory/batches?filter=all&take=200`, tokB))
    const j = await body(r)
    const ids = (j.batches as { id: string }[]).map((x) => x.id)
    expect(ids).not.toContain(b.id)
  })
})

/* ═══════════ F. sledljivost (trace) ═══════════ */

describe('F. GET /api/inventory/batches/[id]/trace', () => {
  it('dokazane SALE alokacije → exposedOrders + summary matematika + CSV', async () => {
    // NAJRANEJŠI rok od vseh serij artikla (ostanki prejšnjih testov imajo 5–20 dni)
    // → FEFO vzame NAJPREJ to serijo, da je poročilo deterministično
    const b = await mkBatch({ qty: 10, expiryInDays: 1 })
    await db.inventoryItem.update({ where: { id: invItem }, data: { quantity: 10 } })
    const { orderId } = await sellAndDeduct(1)
    // drugo naročilo porabi še 1
    await sellAndDeduct(1)

    const r = await traceGET(req('GET', `/api/inventory/batches/${b.id}/trace`, tokA), params(b.id))
    expect(r.status).toBe(200)
    const j = await body(r)
    const summary = j.summary as Record<string, number>
    expect(summary.received).toBe(10)
    expect(summary.onStock).toBe(8)
    expect(summary.allocatedOut).toBe(2)
    expect(summary.crossCheckOk).toBe(true)
    const allocs = j.allocations as { type: string; quantity: number; indirect: boolean; orderId: string | null }[]
    expect(allocs.length).toBe(2)
    expect(allocs[0].type).toBe('SALE')
    expect(allocs.every((a) => !a.indirect)).toBe(true)
    const exposed = j.exposedOrders as { orderId: string; quantityFromLot: number; items: { name: string }[] }[]
    expect(exposed.length).toBeGreaterThanOrEqual(1)
    expect(exposed.some((e) => e.orderId === orderId)).toBe(true)
    expect(exposed[0].items.length).toBeGreaterThan(0)
    // negotovost je izrecna
    const unc = j.uncertainty as Record<string, string>
    expect(unc.prepIndirect).toBeTruthy()
    expect(unc.noLotClaim).toBeTruthy()

    // CSV izvoz
    const rc = await traceGET(req('GET', `/api/inventory/batches/${b.id}/trace?format=csv`, tokA), params(b.id))
    expect(rc.status).toBe(200)
    expect(rc.headers.get('content-type')).toContain('text/csv')
    expect(rc.headers.get('content-disposition') || '').toContain('.csv')
    const text = await rc.text()
    expect(text.startsWith('﻿')).toBe(true) // BOM
    expect(text).toContain('RestaurantOS sledljivostno poročilo')
    expect(text).toContain('SALE')
  })

  it('serija brez alokacij: prazna lista + VRZEL razložena; tuja lokacija → 403; waiter → 403', async () => {
    const b = await mkBatch({ qty: 1, expiryInDays: 50 })
    const r = await traceGET(req('GET', `/api/inventory/batches/${b.id}/trace`, tokA), params(b.id))
    expect(r.status).toBe(200)
    const j = await body(r)
    expect((j.allocations as unknown[]).length).toBe(0)
    expect((j.summary as Record<string, unknown>).untrackedExplanation).toBeTruthy()

    const rB = await traceGET(req('GET', `/api/inventory/batches/${b.id}/trace`, tokB), params(b.id))
    expect(rB.status).toBe(403)
    const rW = await traceGET(req('GET', `/api/inventory/batches/${b.id}/trace`, tokWaiter), params(b.id))
    expect(rW.status).toBe(403)
  })
})

/* ═══════════ G. lot alert (cron pure) ═══════════ */

describe('G. lot alert — čista pravila', () => {
  it('prvi opomnik; brez ponovitve; re-arm ob premiku alertDate', () => {
    const now = new Date()
    const past = new Date(now.getTime() - 86_400_000)
    const future = new Date(now.getTime() + 5 * 86_400_000)
    // pretekel alertDate + brez prejšnjega → pošlji
    expect(shouldSendLotAlert(past, now, undefined)).toBe(true)
    // že opomnjen (po alertDate) → NE ponovi
    const lastAfter = new Date(past.getTime() + 3600_000).toISOString()
    expect(shouldSendLotAlert(past, now, lastAfter)).toBe(false)
    // re-arm: opomnik poslan pred 3 dnevi (T1); alertDate prestavljen na T1+2d,
    // ki je DANES (now) že pretekel → nova izrecna odločitev zasluži nov opomnik
    const alertMoved = new Date(now.getTime() - 1 * 86_400_000)
    const alertedThreeDaysAgo = new Date(now.getTime() - 3 * 86_400_000).toISOString()
    expect(shouldSendLotAlert(alertMoved, now, alertedThreeDaysAgo)).toBe(true)
    void future
    // bodoči alertDate → NE
    expect(shouldSendLotAlert(future, now, undefined)).toBe(false)
  })

  it('lot-alert location podeduje lokacijo artikla in zavrne neskladne/nevezane serije', () => {
    expect(lotAlertLocationId(null, 'loc-A')).toBe('loc-A')
    expect(lotAlertLocationId('', 'loc-A')).toBe('loc-A')
    expect(lotAlertLocationId('loc-A', null)).toBe('loc-A')
    expect(lotAlertLocationId('loc-A', 'loc-A')).toBe('loc-A')
    expect(lotAlertLocationId('loc-A', 'loc-B')).toBeNull()
    expect(lotAlertLocationId(null, null)).toBeNull()
  })

  it('lotAlertBody: max 5 +števec', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((i) => ({
      id: `x${i}`, lotNumber: `L${i}`, itemName: `Artikel ${i}`, unit: 'kg',
      alertDate: new Date(), expiryDate: null, quantityRemaining: 1, locationId: 'loc-A', supplierName: '',
    }))
    expect(lotAlertBody(rows)).toContain('+2')
    expect(lotAlertBody(rows.slice(0, 3))).not.toContain('+')
  })

  it('runDailyLotAlerts: pretekel alertDate → push + state; brez alertDate → 0', async () => {
    // očisti state marker za čist test
    await db.integration.deleteMany({ where: { name: 'lot-alert-state', type: 'other' } }).catch(() => null)
    const b1 = await mkBatch({ qty: 2, expiryInDays: 40, alertInDays: -1 })
    const legacy = await mkBatch({ qty: 2, locationId: null, expiryInDays: 40, alertInDays: -1 })
    const b2 = await mkBatch({ qty: 2, expiryInDays: 40, alertInDays: 10 }) // bodoči — NE
    const b3 = await mkBatch({ qty: 2, expiryInDays: 40 }) // brez alertDate — NE
    const pushedLocations: string[] = []
    const dispatch = async (_type: 'LOT_ALERT', _payload: unknown, target: { locationId?: string | null }) => {
      pushedLocations.push(target.locationId || '')
    }
    const runDailyLotAlerts = (await import('../src/lib/lot-alert')).runDailyLotAlerts
    const now = new Date()
    const n = await runDailyLotAlerts(now, dispatch)
    expect(n).toBe(2)
    // Obe seriji A (tudi legacy locationId=null) sta združeni v EN push samo za A.
    expect(pushedLocations).toEqual([locA])
    // state zapisan → drugi klic isti dan ne ponovi
    const n2 = await runDailyLotAlerts(new Date(now.getTime() + 1), dispatch)
    expect(n2).toBe(0)
    expect(pushedLocations).toEqual([locA])
    const state = await db.integration.findFirst({ where: { name: 'lot-alert-state', type: 'other' } })
    expect(state).toBeTruthy()
    const cfg = JSON.parse(state?.config || '{}') as Record<string, string>
    expect(cfg[b1.id]).toBeTruthy()
    expect(cfg[legacy.id]).toBeTruthy()
    expect(cfg[b2.id]).toBeUndefined()
    expect(cfg[b3.id]).toBeUndefined()

    // Two overlapping daily invocations must not both dispatch the same lot.
    const raceBatch = await mkBatch({ qty: 2, expiryInDays: 40, alertInDays: -1 })
    const concurrentLocations: string[] = []
    const concurrentDispatch = async (_type: 'LOT_ALERT', _payload: unknown, target: { locationId?: string | null }) => {
      concurrentLocations.push(target.locationId || '')
    }
    const raceNow = new Date(Date.now() + 2_000)
    const [race1, race2] = await Promise.all([
      runDailyLotAlerts(raceNow, concurrentDispatch),
      runDailyLotAlerts(raceNow, concurrentDispatch),
    ])
    expect(race1 + race2).toBe(1)
    expect(concurrentLocations).toEqual([locA])
    const finalState = await db.integration.findFirst({ where: { name: 'lot-alert-state', type: 'other' } })
    const finalConfig = JSON.parse(finalState?.config || '{}') as Record<string, string>
    expect(finalConfig[raceBatch.id]).toBeTruthy()
  })
})

describe('LOW_STOCK location scope and concurrent claims', () => {
  it('groups pushes by inventory location, scopes legacy items to the order, skips unknown scope, and claims once', async () => {
    const ids = [
      `${P}low-a-${RUN}`,
      `${P}low-b-${RUN}`,
      `${P}low-legacy-${RUN}`,
      `${P}low-unmapped-${RUN}`,
    ]
    await db.inventoryItem.createMany({
      data: [
        { id: ids[0]!, name: `${P}Low A`, unit: 'kg', quantity: 0.5, minQuantity: 1, locationId: locA },
        { id: ids[1]!, name: `${P}Low B`, unit: 'kg', quantity: 0.5, minQuantity: 1, locationId: locB },
        { id: ids[2]!, name: `${P}Low legacy`, unit: 'kg', quantity: 0.5, minQuantity: 1, locationId: null },
        { id: ids[3]!, name: `${P}Low unmapped`, unit: 'kg', quantity: 0.5, minQuantity: 1, locationId: null },
      ],
    })

    const deductions = ids.slice(0, 3).map((inventoryItemId, i) => ({
      inventoryItemId,
      name: `fixture ${i}`,
      newQty: 0.5,
    }))
    const dispatches: { locationId?: string | null; body: string }[] = []
    const dispatch = async (_type: 'LOW_STOCK', payload: { body: string }, target: { locationId?: string | null }) => {
      dispatches.push({ locationId: target.locationId, body: payload.body })
    }

    try {
      await Promise.all([
        maybeNotifyLowStock(deductions, { fallbackLocationId: locA, dispatch }),
        maybeNotifyLowStock(deductions, { fallbackLocationId: locA, dispatch }),
      ])
      expect(dispatches).toHaveLength(2)
      const pushA = dispatches.find((d) => d.locationId === locA)
      const pushB = dispatches.find((d) => d.locationId === locB)
      expect(pushA?.body).toContain(`${P}Low A`)
      expect(pushA?.body).toContain(`${P}Low legacy`)
      expect(pushA?.body).not.toContain(`${P}Low B`)
      expect(pushB?.body).toContain(`${P}Low B`)
      expect(pushB?.body).not.toContain(`${P}Low legacy`)

      const beforeUnscoped = dispatches.length
      await maybeNotifyLowStock(
        [{ inventoryItemId: ids[3]!, name: 'unmapped', newQty: 0.5 }],
        { dispatch },
      )
      expect(dispatches).toHaveLength(beforeUnscoped)
    } finally {
      await clearLowStockStateForTest(ids)
    }
  })
})

/* ═══════════ H. register + DDL ═══════════ */

describe('H. register + DDL idempotentnost', () => {
  it('SCHEMA_MIGRATIONS vsebuje lot-governance (32 vnosov: register zrasel do v1.193.0) + i18n SL/HR opis', () => {
    const m = SCHEMA_MIGRATIONS.find((x) => x.id === 'lot-governance')
    expect(m).toBeTruthy()
    expect(m!.endpoint).toBe('/api/admin/migrate-lot-governance')
    expect(SCHEMA_MIGRATIONS.length).toBe(45) // v1.202.0: +inventory-ean (OSS-9) // v1.200.0: +equipment-maintenance (OSS-1) // v1.197.0: +payroll-surcharge-rates (noge doplačil N-27-3) // v1.193.0: +order-item-seats (sedeži #20) // v1.126.0: +crm-campaigns (#11) // v1.125.0: +einvoice-outbox (#4) // v1.116.0: +stock-transfers (#8) // v1.115.0: +payroll-periods (#22) // v1.114.0: +prep-labels (#24) // v1.111.0: +manager-call (#21)
    expect(slDict['mig.lotGovernance.desc']).toBeTruthy()
    expect(hrDict['mig.lotGovernance.desc']).toBeTruthy()
  })

  it('DDL ruta: manager (ni centralna vloga) → 403; owner → alreadyApplied (sqlite ima stolpce)', async () => {
    const r = await ddlPOST(req('POST', '/api/admin/migrate-lot-governance', tokA))
    expect(r.status).toBe(403)
    const r2 = await ddlPOST(req('POST', '/api/admin/migrate-lot-governance', tokOwner))
    expect(r2.status).toBe(200)
    const j = await body(r2)
    expect(j.alreadyApplied).toBe(true)
  })

  it('drift-check matcher: lot-governance ADD/DROP stolpci so znani drift', async () => {
    const { isLotGovernanceStatement } = await import('../scripts/drift-check')
    expect(isLotGovernanceStatement('ALTER TABLE "InventoryBatch" ADD COLUMN "alertDate" DATETIME')).toBe(true)
    expect(isLotGovernanceStatement('ALTER TABLE "InventoryBatch" ADD COLUMN IF NOT EXISTS "holdReason" TEXT NOT NULL DEFAULT \'\'')).toBe(true)
    expect(isLotGovernanceStatement('ALTER TABLE "InventoryBatch" DROP COLUMN "releaseNote"')).toBe(true)
    expect(isLotGovernanceStatement('ALTER TABLE "InventoryItem" ADD COLUMN "alertDate" DATETIME')).toBe(false)
    expect(isLotGovernanceStatement('ALTER TABLE "InventoryBatch" ADD COLUMN "note" TEXT')).toBe(false)
  })
})
