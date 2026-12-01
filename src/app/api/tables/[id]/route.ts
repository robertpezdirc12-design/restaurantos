import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail } from '@/lib/api'
import { guardResource } from '@/lib/tenant'
import { tableStatusToDB, tableStatusToUI, jstr, ORDER_ACTIVE_DB } from '@/lib/map'
import { writeAudit } from '@/lib/audit-chain'
import { assertTableClaimable, CLAIM_WINDOW_MIN } from '@/lib/table-claim'
import { parseTableCapacity, parseTableCoordinate, parseTableNumber } from '@/lib/table-input'

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Issue #4 §1: spreminjanje statusov miz je natakarjska akcija (orders.create).
  // Issue #5 (P0 §C): OPERATIVNI status (natakar) je ločen od TLORISA (posX/posY/zone =
  // konfiguracija prostora → menu.manage, usklajeno z DELETE); prej je orders.create
  // pokrival oboje — natakar je lahko trajno prestavil mize z drag&drop.
  // v1.229.0 (PRIMERJAVA-VMESNIKOV-2026 §4): številka + sedeži sta TUDI konfiguracija
  // prostora ( identiteta mize, ne stanje) → isti menu.manage gate kot tloris.
  const { id } = await params
  const body = await req.json().catch(() => null)
  const isFloorPlan = body?.posX !== undefined || body?.posY !== undefined || body?.zone !== undefined
    || body?.number !== undefined || body?.seats !== undefined
  const user = await requirePermission(req, isFloorPlan ? 'menu.manage' : 'orders.create')
  if (isResponse(user)) return user
  const data: Record<string, unknown> = {}
  if (body?.status) data.status = tableStatusToDB(String(body.status))
  if (body?.posX !== undefined) {
    const posX = parseTableCoordinate(body.posX)
    if (posX === null) return fail('Položaj mize mora biti veljavno število.', 400)
    data.posX = posX
  }
  if (body?.posY !== undefined) {
    const posY = parseTableCoordinate(body.posY)
    if (posY === null) return fail('Položaj mize mora biti veljavno število.', 400)
    data.posY = posY
  }
  if (body?.zone !== undefined) data.area = String(body.zone)
  // Table.number is PostgreSQL Int, so reject decimals and out-of-range values
  // before they reach Prisma (create and update share the same validator).
  if (body?.number !== undefined) {
    const number = parseTableNumber(body.number)
    if (number === null) return fail('Številka mize mora biti celo število med 1 in 2147483647.', 400)
    data.number = number
  }
  if (body?.seats !== undefined) {
    const capacity = parseTableCapacity(body.seats)
    if (capacity === null) return fail('Sedežev mora biti med 1 in 30.', 400)
    data.capacity = capacity
  }
  if (Object.keys(data).length === 0) return fail('Ni sprememb.')
  const existing = await db.table.findUnique({ where: { id }, select: { locationId: true, number: true, capacity: true, area: true } })
  if (!existing) return fail('Miza ne obstaja.', 404)
  // Issue #4 §1: miza mora pripadati lokaciji uporabnika
  const locRes = await guardResource(user, existing.locationId)
  if (locRes) return locRes
  // v1.229.0: preimenovalni konflikt — številka je unique (number_locationId);
  // eksplicitna 409 z imenom mize, ki jo drži (P2002 past iz POST se tu ne sme ponoviti).
  if (data.number !== undefined && data.number !== existing.number) {
    const clash = await db.table.findUnique({ where: { number_locationId: { number: data.number as number, locationId: existing.locationId } } })
    if (clash) return fail(`Miza s številko ${data.number} že obstaja.`, 409)
  }
  // v1.240.0 (§16 E, B-načrt 2) — varovalec zasedenosti: prehod na 'occupied'
  // prek te rute (ročno) ne sme TIHO povoziti mize z dejavno rezervacijo, ki
  // se začne v oknu [now, now+120 min). Natakarjeva PRAVILNA pot za gosta z
  // rezervacijo je gumb Usajeno na rezervaciji (zaklep + actualArrival);
  // ročni 'occupied' je izredno popravljanje stanja — zato izrecen preglasi
  // (force: true, vzorec allowOutsideHours) + revizija, ne tiha zasedba.
  // Prehod occupied → occupied je idempotenten no-op in gre čez brez varovalca.
  if (data.status === 'occupied') {
    const fresh = await db.table.findUnique({ where: { id }, select: { status: true } })
    if (fresh && fresh.status !== 'occupied') {
      const claim = await assertTableClaimable(db, {
        tableId: id,
        expectLocationId: existing.locationId,
        at: new Date(),
        durationMin: CLAIM_WINDOW_MIN,
      })
      if (!claim.ok && claim.code === 'reservation_conflict') {
        if (body?.force !== true) {
          return ok({ error: claim.message, code: 'TABLE_TIME_CONFLICT', overrideRequired: true }, 409)
        }
        await writeAudit(db, { userId: user.sub, action: 'TABLE_OCCUPIED_OVERRIDE', entityType: 'Table', entityId: id, details: jstr({ number: existing.number, conflict: claim.message, forcedBy: user.name }), locationId: existing.locationId }).catch(() => {})
      } else if (!claim.ok && claim.code === 'wrong_location') {
        return fail('Miza ne pripada pričakovani lokaciji.', 409)
      }
    }
  }
  let table
  try {
    table = await db.table.update({ where: { id }, data })
  } catch (e) {
    const code = (e as { code?: string })?.code
    if (code === 'P2002') return fail(`Miza s številko ${data.number ?? existing.number} že obstaja.`, 409)
    if (code === 'P2025') return fail('Miza ne obstaja.', 404)
    throw e
  }
  // v1.229.0: revizija konfiguracije (status ostane operativen brez revizije — vsak 15 s
  // cikel bi zasipal verigo; enaka disciplina kot POST/DELETE).
  if (data.number !== undefined || data.capacity !== undefined || data.area !== undefined) {
    await writeAudit(db, { userId: user.sub, action: 'TABLE_UPDATE', entityType: 'Table', entityId: id, details: jstr({ from: { number: existing.number, capacity: existing.capacity, area: existing.area }, to: { number: table.number, capacity: table.capacity, area: table.area } }), locationId: existing.locationId })
  }
  return ok({ table: { ...table, status: tableStatusToUI(table.status) } })
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // P2 audit N1: brisanje miz = konfiguracija prostora — kanonično dovoljenje menu.manage
  // (ROLE_DEFAULTS: owner/admin/manager → OWNER/MANAGER nista več blokirana, ADMIN ostane;
  // staff/waiter/bar/chef/kitchen → 403). Lokacijski gate ostaja.
  const user = await requirePermission(req, 'menu.manage')
  if (isResponse(user)) return user
  const { id } = await params
  const existing = await db.table.findUnique({ where: { id }, select: { locationId: true, number: true } })
  if (!existing) return fail('Miza ne obstaja.', 404)
  // Issue #4 §1: brisanje tujokra lokacijskega vira je zavrnjeno (fail-closed)
  const locRes = await guardResource(user, existing.locationId)
  if (locRes) return locRes
  // Atomarno brisanje le, če miza nima aktivnega ali zadržanega naročila (brez TOCTOU okna).
  const activeStatuses = [...ORDER_ACTIVE_DB, 'hold'] as ('open' | 'sent' | 'prepared' | 'hold')[]
  const deleted = await db.table.deleteMany({
    where: {
      id,
      Order: { none: { status: { in: activeStatuses } } },
    },
  })
  if (deleted.count === 0) {
    const current = await db.table.findUnique({ where: { id }, select: { id: true } })
    if (!current) return fail('Miza ne obstaja.', 404)
    return fail('Mize z aktivnim ali zadržanim naročilom ni mogoče izbrisati.', 409)
  }
  // 33-c (audit §6): brisanje mize je zdaj revidirano (prej brez revizije)
  await writeAudit(db, { userId: user.sub, action: 'TABLE_DELETE', entityType: 'Table', entityId: id, details: jstr({ number: existing.number }), locationId: existing.locationId })
  return ok({ deleted: true })
}
