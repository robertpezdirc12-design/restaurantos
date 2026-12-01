import { NextRequest } from 'next/server'
import type { TableStatus } from '@/lib/prisma-types'
import { db } from '@/lib/db'
import { requireAuth, requirePermission, requireUserLocation, isResponse, ok, fail, locationScope } from '@/lib/api'
import { assertOrgScope } from '@/lib/tenant'
import { mapTable, tableStatusToDB, nid, jstr, ORDER_ACTIVE_DB } from '@/lib/map'
import { writeAudit } from '@/lib/audit-chain'
import { parseTableCapacity, parseTableCoordinate, parseTableNumber } from '@/lib/table-input'

export async function GET(req: NextRequest) {
  const user = await requireAuth(req)
  if (isResponse(user)) return user
  const tables = await db.table.findMany({
    where: await locationScope(user),
    // OSS-4 (v1.204.0): include razširjen na 'hold' — zadržano naročilo TUDI zaseda
    // mizo (Issue #70 kanonična izpeljava: brez tega bi zadržana miza padla v DIRTY).
    // activeOrder ostane SAMO aktivni tok (urejevalnik/fire tarča); zadržano gre v
    // ločeno polje heldOrderId (aditivno, 0 DDL).
    include: { Order: { where: { status: { in: [...ORDER_ACTIVE_DB, 'hold'] } }, include: { OrderItem: true, Employee_Order_employeeIdToEmployee: { select: { name: true } } } } },
    orderBy: [{ area: 'asc' }, { number: 'asc' }],
  })
  // QA-val v1.220.0 (najdba #4, P1): usajeni vnosi čakalne liste držijo mizo
  // (PATCH /api/waitlist zaklene status 'occupied' v isti transakciji). Naložimo
  // jih znotraj istega obsega lokacij, da mapTable razlikuje „zastarelo occupied“
  // (→ DIRTY po Issue #70) od „occupied iz usaditve“ (→ OCCUPIED + seatedGuest).
  const seatedEntries = await db.waitlistEntry.findMany({
    where: { status: 'seated', tableId: { not: null }, ...(await locationScope(user)) },
    select: { tableId: true, guestName: true, partySize: true },
    orderBy: { seatedAt: 'desc' },
  })
  const seatedByTable = new Map<string, { guestName: string; party: number }>()
  for (const w of seatedEntries) {
    if (w.tableId && !seatedByTable.has(w.tableId)) {
      seatedByTable.set(w.tableId, { guestName: w.guestName, party: w.partySize })
    }
  }
  return ok({ tables: tables.map((t) => {
    const active = t.Order.find((o) => ORDER_ACTIVE_DB.includes(o.status)) ?? null
    const held = !active ? (t.Order.find((o) => o.status === 'hold') ?? null) : null
    return mapTable(
      { ...t, items: active?.OrderItem },
      active ? { ...active, items: active.OrderItem } : null,
      held ? { ...held, items: held.OrderItem } : null,
      seatedByTable.get(t.id) ?? null,
    )
  }) })
}

export async function POST(req: NextRequest) {
  // P2 audit N1: kreiranje miz = konfiguracija prostora — kanonično dovoljenje menu.manage
  // (ROLE_DEFAULTS: owner/admin/manager imajo vsa dovoljenja → OWNER NI VEČ blokiran;
  // staff/waiter/bar/chef/kitchen → 403). Usklajeno z menus/categories po 31-b.
  const user = await requirePermission(req, 'menu.manage')
  if (isResponse(user)) return user
  const body = await req.json().catch(() => null)
  const number = parseTableNumber(body?.number ?? body?.name)
  if (number === null) return fail('Številka mize mora biti celo število med 1 in 2147483647.', 400)

  const rawCapacity = body?.seats ?? body?.capacity
  const capacity = rawCapacity == null ? 4 : parseTableCapacity(rawCapacity)
  if (capacity === null) return fail('Sedežev mora biti med 1 in 30.', 400)

  const rawPosX = body?.posX
  const rawPosY = body?.posY
  const posX = rawPosX == null ? 40 : parseTableCoordinate(rawPosX)
  const posY = rawPosY == null ? 40 : parseTableCoordinate(rawPosY)
  if (posX === null || posY === null) return fail('Položaj mize mora biti veljavno število.', 400)

  const locationId = requireUserLocation(user, body?.locationId)
  if (isResponse(locationId)) return locationId
  const orgGuard = await assertOrgScope(user, locationId)
  if (orgGuard) return orgGuard
  const exists = await db.table.findUnique({ where: { number_locationId: { number, locationId } } })
  if (exists) return fail(`Miza s številko ${number} že obstaja.`, 409)
  let table
  try {
    table = await db.table.create({
      data: {
        id: nid(), number, capacity,
        area: String(body?.zone ?? body?.area ?? 'Glavna dvorana'), posX, posY,
        status: tableStatusToDB('FREE') as TableStatus, locationId,
      },
    })
  } catch (e) {
    if ((e as { code?: string })?.code === 'P2002') {
      return fail(`Miza s številko ${number} že obstaja.`, 409)
    }
    throw e
  }
  // 33-c (audit §6): kreiranje mize je zdaj revidirano (prej brez revizije)
  await writeAudit(db, { userId: user.sub, action: 'TABLE_CREATE', entityType: 'Table', entityId: table.id, details: jstr({ number, capacity: table.capacity, area: table.area }), locationId: locationId })
  return ok({ table: mapTable(table) }, 201)
}
