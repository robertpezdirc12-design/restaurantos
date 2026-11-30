/**
 * Val `410` — Prisma 7 DriverAdapterError varnost, posredovanje infra napak in
 * mutacijske 404/409 varovalke:
 *   1. `src/lib/db-error.ts` — `isNotFoundError`, `isUniqueConstraintError`,
 *      `isForeignKeyError`, Prisma 7 `DriverAdapterError` klasifikacija v
 *      `describeDbError()` (brez uhajanja gostitelja/poverilnic) in `logDbError`.
 *   2. `migrate-*` rute — manjkajoča shema (`isMissingSchemaError`) nadaljuje v
 *      DDL, infrastrukturna napaka (`P1001`/`08001`) pa vrne `500` in zapiše log.
 *   3. Runtime & mutacijske API rute — sočasni `P2025 → 404`, `P2002 → 409` in
 *      `P2003 → 409` na `.delete()` / `create()` / `update()` točkah ter prenos
 *      infra napak mimo `isMissingSchemaError` rezerv.
 *   4. Gostovski UI (`display`, `kiosk`, `m`, `pay`, `r`, `s`) in `enterprise-tab`
 *      varno razčlenjujejo ne-JSON odzive pred `!res.ok`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { createToken, employeePinFields } from '@/lib/auth'
import { db } from '@/lib/db'
import {
  describeDbError,
  isForeignKeyError,
  isNotFoundError,
  isUniqueConstraintError,
  logDbError,
} from '@/lib/db-error'
import { sweepTestFixtures } from './helpers/fixture-sweep'
import { POST as migrateUtmPOST } from '../src/app/api/admin/migrate-utm/route'
import { POST as migrateDocsPOST } from '../src/app/api/admin/migrate-documents/route'
import { POST as migrateKdsSeqPOST } from '../src/app/api/admin/migrate-kds-ticket-sequence/route'
import { POST as migratePaylinkSplitPOST } from '../src/app/api/admin/migrate-paylink-split/route'
import { POST as jobsPOST } from '../src/app/api/jobs/route'
import { POST as suppliersPOST, PATCH as suppliersPATCH } from '../src/app/api/suppliers/route'
import { PATCH as locationPATCH } from '../src/app/api/locations/[id]/route'
import { PATCH as devicePATCH, DELETE as deviceDELETE } from '../src/app/api/devices/[id]/route'
import { DELETE as menuDELETE } from '../src/app/api/menus/[id]/route'
import { POST as specialHoursPOST } from '../src/app/api/opening-hours/special/route'
import { PATCH as employeePATCH } from '../src/app/api/employees/[id]/route'

const root = join(import.meta.dir, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

const PREFIX = 'w410-'
const orgId = `${PREFIX}org`
const brandId = `${PREFIX}brand`
const propId = `${PREFIX}prop`
const locA = `${PREFIX}locA`
const empAdmin = `${PREFIX}admin`
const catId = `${PREFIX}cat`
const menuId = `${PREFIX}menu`
const itemId = `${PREFIX}item`
const jobId = `${PREFIX}job`
const supId = `${PREFIX}sup`
const devId = `${PREFIX}dev`

let tokAdmin = ''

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

function driverErr(
  code: string,
  cause: { kind?: string; originalCode?: string; code?: string; originalMessage?: string },
): Error {
  return Object.assign(new Error(`Prisma ${code}`), {
    code,
    meta: {
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause,
      },
    },
  })
}

beforeAll(async () => {
  await sweepTestFixtures(db, [PREFIX])
  await db.organization.create({ data: { id: orgId, name: `${PREFIX}Org`, slug: `${PREFIX}org` } })
  await db.brand.create({ data: { id: brandId, name: `${PREFIX}Brand`, organizationId: orgId } })
  await db.property.create({ data: { id: propId, name: `${PREFIX}Prop`, brandId } })
  await db.location.create({
    data: { id: locA, name: `${PREFIX}Ljubljana`, code: `${PREFIX}A`, propertyId: propId, isActive: true, timezone: 'Europe/Ljubljana' },
  })
  const pin = employeePinFields('410987', `${PREFIX}admin@example.test`)
  await db.employee.create({
    data: {
      id: empAdmin,
      name: `${PREFIX}Admin`,
      email: `${PREFIX}admin@example.test`,
      role: 'ADMIN',
      locationId: locA,
      status: 'active',
      sessionVersion: 0,
      ...pin,
    },
  })
  await db.menu.create({ data: { id: menuId, name: `${PREFIX}Menu`, locationId: locA, isActive: true } })
  await db.category.create({ data: { id: catId, name: `${PREFIX}Cat`, menuId, sortOrder: 1 } })
  await db.menuItem.create({ data: { id: itemId, name: `${PREFIX}Pizza`, categoryId: catId, price: 12.5, vatRate: 9.5 } })
  await db.job.create({ data: { id: jobId, name: `${PREFIX}Natakar410`, permissions: '[]', basePayRate: 10 } })
  await db.supplier.create({ data: { id: supId, name: `${PREFIX}Dobavitelj410`, code: `${PREFIX}SUP410` } })
  await db.deviceRegistry.create({
    data: { id: devId, deviceId: `${PREFIX}tok_device_01`, name: `${PREFIX}Kiosk`, type: 'kiosk', locationId: locA, status: 'online' },
  })
  tokAdmin = createToken({ sub: empAdmin, name: `${PREFIX}Admin`, role: 'ADMIN', loc: locA, sv: 0 })
})

afterAll(async () => {
  await db.job.deleteMany({ where: { id: jobId } }).catch(() => null)
  await db.job.deleteMany({ where: { name: { startsWith: `${PREFIX}Job` } } }).catch(() => null)
  await db.supplier.deleteMany({ where: { id: supId } }).catch(() => null)
  await db.deviceRegistry.deleteMany({ where: { id: devId } }).catch(() => null)
  await sweepTestFixtures(db, [PREFIX])
})

describe('1. db-error.ts — Prisma 7 DriverAdapterError klasifikacija in pomožniki', () => {
  test('isNotFoundError prepozna samo P2025', () => {
    expect(isNotFoundError(Object.assign(new Error('not found'), { code: 'P2025' }))).toBe(true)
    expect(isNotFoundError(Object.assign(new Error('dup'), { code: 'P2002' }))).toBe(false)
    expect(isNotFoundError(null)).toBe(false)
  })

  test('isUniqueConstraintError pokriva P2002 ter PG/SQLite DriverAdapterError', () => {
    expect(isUniqueConstraintError(Object.assign(new Error('dup'), { code: 'P2002' }))).toBe(true)
    expect(isUniqueConstraintError(driverErr('P2002', { kind: 'UniqueConstraintViolation', originalCode: '23505' }))).toBe(true)
    expect(isUniqueConstraintError(driverErr('P2010', { kind: 'sqlite', originalCode: '2067' }))).toBe(true)
    expect(isUniqueConstraintError(driverErr('P2010', { kind: 'sqlite', originalCode: 'SQLITE_CONSTRAINT_PRIMARYKEY' }))).toBe(true)
    expect(isUniqueConstraintError(Object.assign(new Error('fk'), { code: 'P2003' }))).toBe(false)
    expect(isUniqueConstraintError(undefined)).toBe(false)
  })

  test('isForeignKeyError pokriva P2003 ter ForeignKeyConstraintViolation / RestrictViolation / 23503 / 787', () => {
    expect(isForeignKeyError(Object.assign(new Error('fk'), { code: 'P2003' }))).toBe(true)
    expect(isForeignKeyError(driverErr('P2003', { kind: 'ForeignKeyConstraintViolation', originalCode: '23503' }))).toBe(true)
    expect(isForeignKeyError(driverErr('P2003', { kind: 'RestrictViolation', originalCode: '23503' }))).toBe(true)
    expect(isForeignKeyError(driverErr('P2010', { kind: 'sqlite', originalCode: '787' }))).toBe(true)
    expect(isForeignKeyError(Object.assign(new Error('dup'), { code: 'P2002' }))).toBe(false)
  })

  test('describeDbError razvrsti Prisma 7 DriverAdapterError brez uhajanja občutljivih podatkov', () => {
    const secretHost = 'secret-db-host.internal:5432'
    const cases: [Error, string][] = [
      [driverErr('P2010', { kind: 'TableDoesNotExist', originalCode: '42P01', originalMessage: secretHost }), 'schema'],
      [driverErr('P2010', { kind: 'AuthenticationFailed', originalCode: '28P01', originalMessage: secretHost }), 'auth'],
      [driverErr('P2010', { kind: 'DatabaseDoesNotExist', originalCode: '3D000', originalMessage: secretHost }), 'not_found'],
      [driverErr('P2010', { kind: 'DatabaseNotReachable', originalCode: '08001', originalMessage: secretHost }), 'unreachable'],
      [driverErr('P2010', { kind: 'TooManyConnections', originalMessage: secretHost }), 'unreachable'],
      [driverErr('P2010', { kind: 'TlsConnectionError', originalMessage: secretHost }), 'tls'],
      [driverErr('P2010', { kind: 'SocketTimeout', originalCode: '57014', originalMessage: secretHost }), 'timeout'],
    ]
    for (const [err, expectedCat] of cases) {
      const desc = describeDbError(err)
      expect(desc.category).toBe(expectedCat as never)
      expect(JSON.stringify(desc)).not.toContain(secretHost)
    }
  })

  test('logDbError izpiše [driver=...] kontekst za DriverAdapterError', () => {
    const lines: string[] = []
    const origErr = console.error
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    try {
      logDbError('w410:test', driverErr('P2010', { kind: 'DatabaseNotReachable', originalCode: '08001', originalMessage: 'timeout' }))
    } finally {
      console.error = origErr
    }
    expect(lines.some((l) => l.includes('[driver=DatabaseNotReachable]') && l.includes('w410:test'))).toBe(true)
  })
})

describe('2. migrate-* rute — infra napaka vrne 500 (nikoli tihega 200)', () => {
  test('migrate-utm, migrate-documents in migrate-kds-ticket-sequence ob P1001/08001 vrnejo 500', async () => {
    const holder = db as unknown as {
      $queryRawUnsafe?: (...args: unknown[]) => Promise<unknown>
      $executeRawUnsafe?: (...args: unknown[]) => Promise<unknown>
    }
    const origLog = console.error
    const logged: string[] = []
    console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
    holder.$queryRawUnsafe = async () => {
      throw driverErr('P2010', { kind: 'DatabaseNotReachable', originalCode: '08001', originalMessage: 'connection lost' })
    }
    holder.$executeRawUnsafe = async () => {
      throw Object.assign(new Error('Cannot reach db'), { code: 'P1001' })
    }
    try {
      const rUtm = await migrateUtmPOST(req('/api/admin/migrate-utm', tokAdmin, 'POST'))
      expect(rUtm.status).toBe(500)
      expect(await rUtm.text()).not.toContain('connection lost')

      const rDocs = await migrateDocsPOST(req('/api/admin/migrate-documents', tokAdmin, 'POST'))
      expect(rDocs.status).toBe(500)
      expect(await rDocs.text()).not.toContain('connection lost')

      const rKds = await migrateKdsSeqPOST(req('/api/admin/migrate-kds-ticket-sequence', tokAdmin, 'POST'))
      expect(rKds.status).toBe(500)
      expect(await rKds.text()).not.toContain('connection lost')
    } finally {
      // Prisma 7: brisanje lastne lastnosti obnovi Proxy trap, da tx.$queryRawUnsafe
      // v kasnejših transakcijah ne ostane vezan na globalni db (libsql deadlock).
      delete holder.$queryRawUnsafe
      delete holder.$executeRawUnsafe
      console.error = origLog
    }
    expect(logged.some((l) => l.includes('[db-error]'))).toBe(true)
  })

  test('migrate-paylink-split ob P1001 vrne 500 brez DDL in ob manjkajočem PayLink vrne 409', async () => {
    const holder = db as unknown as {
      $queryRawUnsafe?: (...args: unknown[]) => Promise<unknown>
      $executeRawUnsafe?: (...args: unknown[]) => Promise<unknown>
    }
    const origLog = console.error
    console.error = () => {}
    let ddlCalls = 0
    holder.$executeRawUnsafe = async () => {
      ddlCalls += 1
      return 0
    }
    try {
      holder.$queryRawUnsafe = async () => {
        throw Object.assign(new Error('Can\'t reach database server at secret-host:5432'), { code: 'P1001' })
      }
      const r500 = await migratePaylinkSplitPOST(req('/api/admin/migrate-paylink-split', tokAdmin, 'POST'))
      expect(r500.status).toBe(500)
      expect(await r500.text()).not.toContain('secret-host')
      expect(ddlCalls).toBe(0)

      holder.$queryRawUnsafe = async () => {
        throw driverErr('P2010', { kind: 'TableDoesNotExist', originalCode: '42P01', originalMessage: 'relation "PayLink" does not exist' })
      }
      const r409 = await migratePaylinkSplitPOST(req('/api/admin/migrate-paylink-split', tokAdmin, 'POST'))
      expect(r409.status).toBe(409)
      expect(ddlCalls).toBe(0)
    } finally {
      delete holder.$queryRawUnsafe
      delete holder.$executeRawUnsafe
      console.error = origLog
    }
    // Pin: tx.$queryRawUnsafe po obnovitvi Proxy trapa ostane znotraj transakcije (brez deadlocka)
    const txCols = await db.$transaction(async (tx) => {
      await tx.auditLog.updateMany({ where: { id: '__w410_noop__' }, data: { action: 'NOOP' } })
      return (await tx.$queryRawUnsafe('PRAGMA table_info("InventoryBatch")')) as unknown[]
    }, { timeout: 2000 })
    expect(Array.isArray(txCols) && txCols.length > 0).toBe(true)
  })
})

describe('3. API mutacijska trdnost (P2025 → 404, P2002/P2003 → 409)', () => {
  test('POST /api/jobs ob P2002 vrne 409', async () => {
    const holder = db.job as unknown as { create: (...a: unknown[]) => Promise<unknown> }
    const orig = holder.create.bind(db.job)
    holder.create = async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }) }
    try {
      const r = await jobsPOST(req('/api/jobs', tokAdmin, 'POST', { name: `${PREFIX}JobRace`, payRate: 12, permissions: [] }))
      expect(r.status).toBe(409)
    } finally {
      holder.create = orig
    }
  })

  test('POST /api/suppliers P2002 → 409; PATCH /api/suppliers P2025 → 404', async () => {
    const holder = db.supplier as unknown as {
      create: (...a: unknown[]) => Promise<unknown>
      update: (...a: unknown[]) => Promise<unknown>
    }
    const origCreate = holder.create.bind(db.supplier)
    const origUpdate = holder.update.bind(db.supplier)
    holder.create = async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }) }
    holder.update = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }) }
    try {
      const rDup = await suppliersPOST(req('/api/suppliers', tokAdmin, 'POST', { name: `${PREFIX}SupplierRace` }))
      expect(rDup.status).toBe(409)

      const rPatch = await suppliersPATCH(req('/api/suppliers', tokAdmin, 'PATCH', { id: supId, name: `${PREFIX}Renamed` }))
      expect(rPatch.status).toBe(404)
    } finally {
      holder.create = origCreate
      holder.update = origUpdate
    }
  })

  test('PATCH /api/locations/[id] mapira P2025 → 404 in P2002 → 409 (nikoli 500)', async () => {
    const holder = db.location as unknown as { update: (...a: unknown[]) => Promise<unknown> }
    const orig = holder.update.bind(db.location)
    try {
      holder.update = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }) }
      const r404 = await locationPATCH(req(`/api/locations/${locA}`, tokAdmin, 'PATCH', { name: 'X' }), { params: Promise.resolve({ id: locA }) })
      expect(r404.status).toBe(404)

      holder.update = async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }) }
      const r409 = await locationPATCH(req(`/api/locations/${locA}`, tokAdmin, 'PATCH', { code: `${PREFIX}A` }), { params: Promise.resolve({ id: locA }) })
      expect(r409.status).toBe(409)
    } finally {
      holder.update = orig
    }
  })

  test('DELETE /api/devices/[id], PATCH /api/devices/[id] (revoke) in DELETE /api/menus/[id] ob P2025 → 404, ob P2003 → 409', async () => {
    const devHolder = db.deviceRegistry as unknown as {
      delete: (...a: unknown[]) => Promise<unknown>
      update: (...a: unknown[]) => Promise<unknown>
    }
    const origDevDel = devHolder.delete.bind(db.deviceRegistry)
    const origDevUpd = devHolder.update.bind(db.deviceRegistry)
    const menuHolder = db.menuItem as unknown as { delete: (...a: unknown[]) => Promise<unknown> }
    const origMenuDel = menuHolder.delete.bind(db.menuItem)
    try {
      devHolder.delete = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }) }
      expect((await deviceDELETE(req(`/api/devices/${devId}`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: devId }) })).status).toBe(404)

      devHolder.update = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }) }
      expect((await devicePATCH(req(`/api/devices/${devId}`, tokAdmin, 'PATCH', { action: 'revoke' }), { params: Promise.resolve({ id: devId }) })).status).toBe(404)

      devHolder.delete = async () => { throw Object.assign(new Error('fk'), { code: 'P2003' }) }
      expect((await deviceDELETE(req(`/api/devices/${devId}`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: devId }) })).status).toBe(409)

      menuHolder.delete = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }) }
      expect((await menuDELETE(req(`/api/menus/${itemId}`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: itemId }) })).status).toBe(404)

      menuHolder.delete = async () => { throw Object.assign(new Error('fk'), { code: 'P2003' }) }
      expect((await menuDELETE(req(`/api/menus/${itemId}`, tokAdmin, 'DELETE'), { params: Promise.resolve({ id: itemId }) })).status).toBe(409)
    } finally {
      devHolder.delete = origDevDel
      devHolder.update = origDevUpd
      menuHolder.delete = origMenuDel
    }
  })

  test('PATCH /api/employees/[id] ob P2002 → 409 in ob P2025 → 404', async () => {
    const holder = db.employee as unknown as { update: (...a: unknown[]) => Promise<unknown> }
    const orig = holder.update.bind(db.employee)
    try {
      holder.update = async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }) }
      const r409 = await employeePATCH(req(`/api/employees/${empAdmin}`, tokAdmin, 'PATCH', { status: 'active' }), { params: Promise.resolve({ id: empAdmin }) })
      expect(r409.status).toBe(409)

      holder.update = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }) }
      const r404 = await employeePATCH(req(`/api/employees/${empAdmin}`, tokAdmin, 'PATCH', { status: 'active' }), { params: Promise.resolve({ id: empAdmin }) })
      expect(r404.status).toBe(404)
    } finally {
      holder.update = orig
    }
  })

  test('POST /api/opening-hours/special ob sočasnem P2002 preskoči praznik in za en dan vrne 409', async () => {
    const holder = db.specialOpeningDay as unknown as {
      findUnique: (...a: unknown[]) => Promise<unknown>
      create: (...a: unknown[]) => Promise<unknown>
    }
    const origFind = holder.findUnique.bind(db.specialOpeningDay)
    const origCreate = holder.create.bind(db.specialOpeningDay)
    holder.findUnique = async () => null
    holder.create = async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }) }
    try {
      const rBatch = await specialHoursPOST(
        req('/api/opening-hours/special', tokAdmin, 'POST', {
          holidays: [{ date: '2027-01-01', name: 'Novo leto' }],
          locationId: locA,
        }),
      )
      expect(rBatch.status).toBe(201)
      const body = (await rBatch.json()) as { added: number; skipped: string[] }
      expect(body.added).toBe(0)
      expect(body.skipped).toEqual(['2027-01-01'])

      const rSingle = await specialHoursPOST(
        req('/api/opening-hours/special', tokAdmin, 'POST', {
          date: '2027-01-02',
          isClosed: true,
          note: 'Test',
          locationId: locA,
        }),
      )
      expect(rSingle.status).toBe(409)
    } finally {
      holder.findUnique = origFind
      holder.create = origCreate
    }
  })
})

describe('4. UI fetch varovalke, hooki in worklog disciplina', () => {
  test('vseh 6 gostovskih strani in enterprise-tab varno lovijo .json() napake pred !res.ok', () => {
    const pages = [
      'src/app/display/page.tsx',
      'src/app/kiosk/page.tsx',
      'src/app/m/[token]/page.tsx',
      'src/app/pay/[token]/page.tsx',
      'src/app/r/[token]/page.tsx',
      'src/app/s/[token]/page.tsx',
    ]
    for (const p of pages) {
      const src = read(p)
      expect(src, p).toContain('.json().catch(() => null)')
      expect(src, p).toContain('!res.ok')
    }
    const ent = read('src/components/tabs/enterprise-tab.tsx')
    expect(ent).toContain('.json().catch(() => null)')
    expect(ent).toContain('!r.ok')
    const disp = read('src/app/display/page.tsx')
    expect(disp).toContain('async function unpair()')
    expect(disp).toContain("guest.error.unreachable'")
  })

  test('worklog vrh beleži Task ID vala 410 in ohrani Prisma 7 pin znotraj slice(0, 60000)', () => {
    const wl = read('worklog.md') + read('worklog-ARCHIVE.md')
    expect(wl.slice(0, 60000)).toContain('Task ID: v1.312.0-410-prisma7-safety-hardening')
    expect(wl.slice(0, 60000)).toContain('Task ID: v1.312.0-prisma7-nadgradnja-x')
  })
})
