/**
 * E-POŠTA v PATCH /api/employees/[id] — identiteta za Google prijavo.
 *
 * Kontekst (#142+): Google callback išče zaposlenega po e-pošti; produkcijski
 * vnos ima placeholder naslov (admin@restaurantos.app) in Google račun ne
 * ustreza → "Prijava z Google ni uspela (neznan/deaktiviran račun)". Popravek
 * prek tega PATCH-a (brez neposrednega DB dostopa): CI prebere e-pošto iz
 * LOGIN_GOOGLE_FAILED audit zapisa (entityId) in jo zapiše na admin račun.
 *
 * Ključne pogodbe:
 *  - veljavna sprememba → 200 + DB email + EMPLOYEE_SENSITIVE_UPDATE audit,
 *  - neveljaven format → 400, zaseden naslov → 409,
 *  - PIN prijava PREŽIVI spremembo: pinLookup = f(pin) je neodvisen od emaila
 *    (employeePinFields) — po spremembi je še vedno enak,
 *  - žeton ne nosi emaila (sub=id) → sprememba NE briše sessionVersion,
 *  - enak email kot je trenutni → nič za posodobiti (400).
 *
 * Integracijski del teče na lokalni SQLite (kot cleaner-role.test.ts) — brez
 * query engine lokalno pade; CI je merodajen. Source pini (brez DB) pa tečejo
 * povsod.
 */
import { describe, expect, test, afterAll } from 'bun:test'
import { NextRequest } from 'next/server'
import { readFileSync } from 'node:fs'
import { db } from '../src/lib/db'
import { sweepTestFixtures } from './helpers/fixture-sweep'
import { createToken, employeePinFields } from '../src/lib/auth'
import { PATCH as employeePATCH } from '../src/app/api/employees/[id]/route'

const PREFIX = 'emlfx-'
const RUN = Date.now().toString(36)
const PIN_BASE = String(Date.now()).slice(-6)
const ROUTE = 'src/app/api/employees/[id]/route.ts'

function req(url: string, token: string, method = 'GET', body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

afterAll(async () => {
  await db.auditLog.deleteMany({ where: { entityId: { startsWith: PREFIX } } }).catch(() => null)
  await db.employee.deleteMany({ where: { email: { contains: PREFIX } } }).catch(() => null)
  await db.location.deleteMany({ where: { id: { startsWith: `${PREFIX}loc-` } } }).catch(() => null)
})

const setupP = (async () => {
  await sweepTestFixtures(db, [PREFIX])
  const loc = await db.location.create({
    data: {
      id: `${PREFIX}loc-${RUN}`,
      name: `${PREFIX}Lokacija e-pošte`,
      code: `EMLFX-${RUN.toUpperCase()}`,
      premisesId: `${PREFIX}prem-${RUN}`,
    },
  })
  const fields = employeePinFields(`${PIN_BASE}1`, `${PREFIX}admin-${RUN}@test.local`)
  const admin = await db.employee.create({
    data: {
      id: `${PREFIX}admin-${RUN}`,
      name: `${PREFIX}admin`,
      email: `${PREFIX}admin-${RUN}@test.local`,
      role: 'admin',
      status: 'active',
      sessionVersion: 0,
      locationId: loc.id,
      pin: fields.pin,
      pinLookup: fields.pinLookup,
    },
  })
  const targetFields = employeePinFields(`${PIN_BASE}2`, `${PREFIX}target-${RUN}@test.local`)
  const target = await db.employee.create({
    data: {
      id: `${PREFIX}target-${RUN}`,
      name: `${PREFIX}target`,
      email: `${PREFIX}target-${RUN}@test.local`,
      role: 'waiter',
      status: 'active',
      sessionVersion: 0,
      locationId: loc.id,
      pin: targetFields.pin,
      pinLookup: targetFields.pinLookup,
    },
  })
  return {
    locId: loc.id,
    targetId: target.id,
    adminToken: createToken({ sub: admin.id, name: admin.name, role: 'ADMIN', loc: loc.id, sv: 0 }),
  }
})()

describe('PATCH employees/[id] — e-pošta (integracija na SQLite)', () => {
  test('ADMIN spremeni e-pošto → 200 + DB + audit; pinLookup NEPREMENJEN', async () => {
    const { adminToken, targetId } = await setupP
    const before = await db.employee.findUnique({ where: { id: targetId } })
    const res = await employeePATCH(
      req(`/api/employees/${targetId}`, adminToken, 'PATCH', { email: '  Nova.Gorica@Example.COM ' }),
      { params: Promise.resolve({ id: targetId }) },
    )
    expect(res.status).toBe(200)
    const row = await db.employee.findUnique({ where: { id: targetId } })
    // normalizacija: trim + lowercase
    expect(row?.email).toBe('nova.gorica@example.com')
    // PIN prijava preživi: pinLookup je f(pin) — neodvisen od emaila
    expect(row?.pinLookup).toBe(before?.pinLookup)
    // žeton ne nosi emaila → brez sessionVersion bumpa
    expect(row?.sessionVersion).toBe(before?.sessionVersion)
    // občutljiva akcija = audit zapis z novo e-pošto
    const audit = await db.auditLog.findFirst({
      where: { entityId: targetId, action: 'EMPLOYEE_SENSITIVE_UPDATE' },
    })
    expect(audit).not.toBeNull()
    expect((audit?.details as string) || '').toContain('nova.gorica@example.com')
  })

  test('neveljaven format → 400 (ni spremembe)', async () => {
    const { adminToken, targetId } = await setupP
    const res = await employeePATCH(
      req(`/api/employees/${targetId}`, adminToken, 'PATCH', { email: 'ni-email' }),
      { params: Promise.resolve({ id: targetId }) },
    )
    expect(res.status).toBe(400)
    const row = await db.employee.findUnique({ where: { id: targetId } })
    expect(row?.email).toBe('nova.gorica@example.com') // iz prejšnjega testa — nespremenjen
  })

  test('zaseden e-poštni naslov → 409', async () => {
    const { adminToken, targetId, locId } = await setupP
    // zasedemo naslov na tretjem računu
    const taken = `${PREFIX}taken-${RUN}@test.local`
    const fields = employeePinFields(`${PIN_BASE}3`, taken)
    await db.employee.create({
      data: {
        id: `${PREFIX}taken-${RUN}`,
        name: `${PREFIX}taken`,
        email: taken,
        role: 'staff',
        status: 'active',
        sessionVersion: 0,
        locationId: locId,
        pin: fields.pin,
        pinLookup: fields.pinLookup,
      },
    })
    const res = await employeePATCH(
      req(`/api/employees/${targetId}`, adminToken, 'PATCH', { email: taken }),
      { params: Promise.resolve({ id: targetId }) },
    )
    expect(res.status).toBe(409)
  })

  test('enak email kot trenutni → 400 Nič za posodobiti (idempotentna kontrola)', async () => {
    const { adminToken, targetId } = await setupP
    const row = await db.employee.findUnique({ where: { id: targetId } })
    const res = await employeePATCH(
      req(`/api/employees/${targetId}`, adminToken, 'PATCH', { email: row?.email }),
      { params: Promise.resolve({ id: targetId }) },
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(String(body.error || '')).toContain('Nič za posodobiti')
  })
})

describe('PATCH employees/[id] — e-pošta (source pini, brez DB)', () => {
  const src = readFileSync(ROUTE, 'utf8')

  test('email blok: validacija + zaseden naslov 409 + sensitive audit', () => {
    const block = src.slice(src.indexOf('body.email !== undefined'), src.indexOf('// DOVOLJENJA (permission overrides)'))
    expect(block).toContain('/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/')
    expect(block).toContain('E-poštni naslov je že v uporabi.')
    expect(block).toContain('409')
    expect(block).toContain('sensitive.push(`sprememba e-pošte')
    expect(block).toContain('data.email = email')
  })

  test('email blok NE posega v sessionVersion (žeton ne nosi emaila)', () => {
    const block = src.slice(src.indexOf('// E-POŠTA'), src.indexOf('// DOVOLJENJA (permission overrides)'))
    // ni PRIRASTI sessionVersion (komentar "brez sessionVersion" je dovoljen)
    expect(block).not.toMatch(/sessionVersion\s*=/)
  })

  test('dokumentacija: pinLookup je neodvisen od emaila (PIN prijava preživi)', () => {
    const block = src.slice(src.indexOf('// E-POŠTA'), src.indexOf('// DOVOLJENJA (permission overrides)'))
    expect(block).toContain('pinLookup = f(pin)')
    // employeePinFields: pinLookup = pinLookupValue(pin) — brez emaila
    const auth = readFileSync('src/lib/auth.ts', 'utf8')
    const epf = auth.slice(auth.indexOf('export function employeePinFields'), auth.indexOf('export function employeePinFields') + 260)
    expect(epf).toContain('pinLookup: pinLookupValue(pin)')
  })
})
