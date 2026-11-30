import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail, locationScope, requireUserLocation } from '@/lib/api'
import { guardResource, assertOrgScope } from '@/lib/tenant'
import { nid, jstr, ORDER_ACTIVE_DB } from '@/lib/map'
import { publishEvent } from '@/lib/events'
import { lockReservationCapacity } from '@/lib/reservation-widget'
import { assertTableClaimable, CLAIM_WINDOW_MIN } from '@/lib/table-claim'
import {
  WAITLIST_ACTIVE_STATUSES,
  actualWaitMinutes,
  canTransition,
  isTerminalWaitlistStatus,
  validateEntryInput,
  waitlistStats,
  type WaitlistNotifyStatus,
} from '@/lib/waitlist'
import { attemptWaitlistSms } from '@/lib/waitlist-run'
import { writeAudit } from '@/lib/audit-chain'
import { isForeignKeyError, isNotFoundError } from '@/lib/db-error'

/**
 * Čakalna lista (GitLab issue #1, triage ⑤).
 *
 * GET    — aktivni seznam (waiting/notified, FIFO po prijavi) + zaključeni + statistika
 * POST   — nova prijava gosta (status 'waiting')
 * PATCH  — prehodi stanj (notified/seated/left) + urejanje aktivnega vnosa; usaditev zaklene mizo
 *          in `releaseTable: true` mizo sprosti (v1.162.0 — usajen vnos ostane 'seated')
 * DELETE — brisanje le še aktivnega vnosa (pomota pri vnosu; usajenih ni mogoče brisati)
 */

export async function GET(req: NextRequest) {
  const user = await requirePermission(req, 'reservations.manage')
  if (isResponse(user)) return user

  const url = new URL(req.url)
  const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') ?? 1) || 1))
  const since = new Date(Date.now() - days * 86400_000)

  const rows = await db.waitlistEntry.findMany({
    where: { checkedInAt: { gte: since }, ...(await locationScope(user)) },
    orderBy: { checkedInAt: 'desc' },
    take: 300,
    include: { Table: { select: { number: true, area: true } } },
  })

  const mapRow = (r: (typeof rows)[number]) => ({
    id: r.id,
    guestName: r.guestName,
    guestPhone: r.guestPhone,
    partySize: r.partySize,
    quotedWaitMinutes: r.quotedWaitMinutes,
    actualWaitMinutes: r.actualWaitMinutes,
    preferredArea: r.preferredArea,
    specialNeeds: r.specialNeeds,
    notes: r.notes,
    status: r.status,
    checkedInAt: r.checkedInAt,
    notifiedAt: r.notifiedAt,
    notifyStatus: r.notifyStatus,
    seatedAt: r.seatedAt,
    leftAt: r.leftAt,
    tableId: r.tableId,
    tableNumber: r.Table?.number ?? null,
    locationId: r.locationId,
  })

  const active = rows
    .filter((r) => (WAITLIST_ACTIVE_STATUSES as readonly string[]).includes(r.status))
    .sort((a, b) => +new Date(a.checkedInAt) - +new Date(b.checkedInAt)) // FIFO
    .map(mapRow)
  const finished = rows.filter((r) => isTerminalWaitlistStatus(r.status)).map(mapRow)

  return ok({
    active,
    finished,
    stats: waitlistStats(rows.map((r) => ({ status: r.status, partySize: r.partySize, actualWaitMinutes: r.actualWaitMinutes }))),
    days,
  })
}

export async function POST(req: NextRequest) {
  const user = await requirePermission(req, 'reservations.manage')
  if (isResponse(user)) return user

  const body = await req.json().catch(() => null)
  if (!body) return fail('Manjkajoči ali neveljaven JSON.', 400)

  const v = validateEntryInput({
    guestName: body?.guestName,
    guestPhone: body?.guestPhone,
    partySize: body?.partySize,
    quotedWaitMinutes: body?.quotedWaitMinutes,
    preferredArea: body?.preferredArea,
    specialNeeds: body?.specialNeeds,
    notes: body?.notes,
  })
  if (!v.ok) return fail(v.error, 400)

  const locationId = requireUserLocation(user, body?.locationId)
  if (isResponse(locationId)) return locationId
  const orgGuard = await assertOrgScope(user, locationId)
  if (orgGuard) return orgGuard

  const row = await db.waitlistEntry.create({
    data: {
      id: nid(),
      guestName: v.value.guestName,
      guestPhone: v.value.guestPhone,
      partySize: v.value.partySize,
      quotedWaitMinutes: v.value.quotedWaitMinutes,
      preferredArea: v.value.preferredArea,
      specialNeeds: v.value.specialNeeds,
      notes: v.value.notes,
      status: 'waiting',
      checkedInAt: new Date(),
      employeeId: user.sub,
      locationId,
    },
  })

  // 33-c: chain polja (tamper-evidentna veriga)
  await writeAudit(db, { userId: user.sub, action: 'WAITLIST_ADD', entityType: 'WaitlistEntry', entityId: row.id, details: jstr({ guestName: row.guestName, partySize: row.partySize, quotedWaitMinutes: row.quotedWaitMinutes, locationId }), locationId: locationId })
  await publishEvent('ReservationCreated', {
    entityType: 'WaitlistEntry',
    entityId: row.id,
    // 33-c: locationId v payloadu (lokacijsko vidni dogodki)
    payload: { guestName: row.guestName, partySize: row.partySize, kind: 'waitlist', by: user.name, locationId },
    // Issue #38: verifikovana lokacija vnosa (requireUserLocation)
    locationId,
  }).catch(() => undefined)

  return ok({ entry: { id: row.id, guestName: row.guestName, status: row.status, checkedInAt: row.checkedInAt } }, 201)
}

export async function PATCH(req: NextRequest) {
  const user = await requirePermission(req, 'reservations.manage')
  if (isResponse(user)) return user

  const body = await req.json().catch(() => null)
  if (!body) return fail('Manjkajoči ali neveljaven JSON.', 400)
  const id = String(body?.id || '')
  if (!id) return fail('ID vnosa je obvezen.', 400)

  const rec = await db.waitlistEntry.findUnique({ where: { id } })
  if (!rec) return fail('Vnos ne obstaja.', 404)
  const locRes = await guardResource(user, rec.locationId)
  if (locRes) return locRes

  const to = body?.status !== undefined && body?.status !== null && String(body.status) !== '' ? String(body.status).toLowerCase() : null

  // ── Sprostitev mize, ki jo je zaklenila usaditev (v1.162.0) ──
  // Dejanje NE spreminja statusa vnosa (ostane 'seated' — statistika »Usajeni
  // danes« se ne izgubi). Mizo sprosti le, če je še zasedena, brez aktivnega
  // računa in je medtem ni zasedel novejši usajen vnos — sicer 409, brez ugibanja.
  if (body?.releaseTable === true) {
    if (rec.status !== 'seated') return fail('Miza se sprosti le za usajen vnos.', 409)
    if (!rec.tableId) return fail('Vnos nima dodeljene mize.', 409)
    const table = await db.table.findUnique({
      where: { id: rec.tableId },
      select: { id: true, number: true, locationId: true, status: true },
    })
    if (!table) return fail('Miza ne obstaja več.', 404)
    if (rec.locationId && table.locationId !== rec.locationId) return fail('Miza ne pripada lokaciji vnosa.', 409)
    if (table.status !== 'occupied') return ok({ released: false, tableId: table.id, reason: 'table_not_occupied' })
    const activeOrder = await db.order.findFirst({
      where: { tableId: table.id, status: { in: ORDER_ACTIVE_DB } },
      select: { id: true },
    })
    if (activeOrder) return fail(`Miza ${table.number} ima odprt račun — najprej zaključi naročilo.`, 409)
    const newer = await db.waitlistEntry.findFirst({
      where: {
        tableId: table.id,
        status: 'seated',
        id: { not: rec.id },
        seatedAt: { gt: rec.seatedAt ?? rec.checkedInAt },
      },
      select: { guestName: true },
      orderBy: { seatedAt: 'desc' },
    })
    if (newer) return fail(`Mizo ${table.number} je medtem zasedel drug vnos (${newer.guestName}) — sprosti ga tam.`, 409)
    const freed = await db.table.updateMany({ where: { id: table.id, status: 'occupied' }, data: { status: 'available' } })
    if (freed.count === 0) return ok({ released: false, tableId: table.id, reason: 'table_not_occupied' })
    await writeAudit(db, { userId: user.sub, action: 'WAITLIST_TABLE_RELEASED', entityType: 'WaitlistEntry', entityId: id, details: jstr({
          guestName: rec.guestName, tableId: table.id, tableNumber: table.number, seatedAt: rec.seatedAt,
        }), locationId: rec.locationId })
    return ok({ released: true, tableId: table.id, tableNumber: table.number })
  }

  // ── Ponovni poskus SMS (v1.188.0) — samo za obveščenega gosta ──
  // Utegljivost: host popravi telefonsko številko (urejanje spodaj) in znova
  // pošlje, če je bil prejšnji poskus failed. Idempotentno po dejanju: vsak
  // klik je NOV poskus (zanemarljiva cena, uporabnikova izrecna odločitev).
  if (!to && body?.resend === true) {
    if (rec.status !== 'notified') return fail('Ponovni SMS je mogoč samo za obveščenega gosta.', 409)
    const notifyStatus = await attemptWaitlistSms({ entryId: id, locationId: rec.locationId, phone: rec.guestPhone, guestName: rec.guestName })
    await writeAudit(db, { userId: user.sub, action: 'WAITLIST_SMS_RESEND', entityType: 'WaitlistEntry', entityId: id, details: jstr({
          guestName: rec.guestName, notifyStatus,
        }), locationId: rec.locationId })
    return ok({ entry: { id, status: rec.status, notifyStatus }, notifyStatus })
  }

  // ── Urejanje aktivnega vnosa (brez prehoda) ──
  if (!to) {
    if (isTerminalWaitlistStatus(rec.status)) return fail(`Vnos je že zaključen (${rec.status}) — urejanje ni mogoče.`, 409)
    const data: Record<string, unknown> = {}
    if (body?.guestPhone !== undefined) data.guestPhone = String(body.guestPhone || '').trim().slice(0, 40)
    if (body?.preferredArea !== undefined) data.preferredArea = String(body.preferredArea || '').trim().slice(0, 60)
    if (body?.specialNeeds !== undefined) data.specialNeeds = String(body.specialNeeds || '').trim().slice(0, 300)
    if (body?.notes !== undefined) data.notes = String(body.notes || '').trim().slice(0, 300)
    if (body?.quotedWaitMinutes !== undefined) {
      const q = Math.round(Number(body.quotedWaitMinutes))
      if (!Number.isFinite(q) || q < 0 || q > 600) return fail('Napovedani čas mora biti med 0 in 600 minutami.', 400)
      data.quotedWaitMinutes = q
    }
    if (Object.keys(data).length === 0) return fail('Ni podatkov za posodobitev.', 400)
    const updated = await db.waitlistEntry.update({ where: { id }, data })
    await writeAudit(db, { userId: user.sub, action: 'WAITLIST_UPDATE', entityType: 'WaitlistEntry', entityId: id, details: jstr({ guestName: rec.guestName, ...data }), locationId: rec.locationId })
    return ok({ entry: { id: updated.id, status: updated.status, quotedWaitMinutes: updated.quotedWaitMinutes } })
  }

  // ── Prehod stanja ──
  if (!canTransition(rec.status, to)) {
    const err = rec.status === to
      ? `Vnos je že v stanju ${rec.status}.`
      : `Prehod ${rec.status} → ${to} ni dovoljen.`
    return fail(err, 409)
  }

  const now = new Date()
  const data: Record<string, unknown> = { status: to }

  if (to === 'notified') {
    data.notifiedAt = now
  } else if (to === 'seated') {
    data.seatedAt = now
    data.actualWaitMinutes = actualWaitMinutes(rec.checkedInAt, now)
    // v1.240.0 (§16 E, B-načrt 2): preverba zasedenosti mize se je preselila
    // ZNOTRAJ transakcije (assertTableClaimable — fizična + rezervacijska
    // plasti). Prej je bil pogoj le Table.status === 'occupied': miza z
    // rezervacijo, ki se začne čez 30 min, je bila "prosta" — čakalna vrsta
    // jo je zasedla in povozila rezervacijo. Zdaj: okno [now, now+120 min)
    // (standardni obrat mize) ne sme biti prekrito z drugo DEJAVNO
    // rezervacijo (lastna rezervacija vnosa — WaitlistEntry.reservationId —
    // je izključena).
    if (body?.tableId) {
      const tableId = String(body.tableId)
      const table = await db.table.findUnique({ where: { id: tableId }, select: { id: true, locationId: true } })
      if (!table) return fail('Miza ne obstaja.', 404)
      if (rec.locationId && table.locationId !== rec.locationId) return fail('Miza ne pripada lokaciji vnosa.', 400)
      data.tableId = tableId
    }
  } else if (to === 'left') {
    data.leftAt = now
  }

  try {
    const updated = await db.$transaction(async (tx) => {
      // Usaditev: miza zaklenjena v isti transakciji (pogojno — samo če ni vmes zasedena).
      // v1.240.0: claim preverba (fizična + rezervacijska plast) ZNOTRAJ transakcije
      // + lockReservationCapacity serializira z ustvarjalci rezervacij na lokaciji
      // (prej je lahko nova rezervacija "priletela" med preverbo in zaklepom).
      if (data.tableId) {
        await lockReservationCapacity(tx, rec.locationId || '')
        const claim = await assertTableClaimable(tx, {
          tableId: String(data.tableId),
          expectLocationId: rec.locationId,
          at: now,
          durationMin: CLAIM_WINDOW_MIN,
          ...(rec.reservationId ? { excludeReservationId: rec.reservationId } : {}),
        })
        if (!claim.ok) return { claimError: claim.message }
        const lock = await tx.table.updateMany({
          where: { id: String(data.tableId), status: { not: 'occupied' } },
          data: { status: 'occupied' },
        })
        if (lock.count === 0) return { claimError: 'Miza je bila vmes zasedena — osveži in poskusi znova.' }
      }
      return { row: await tx.waitlistEntry.update({ where: { id }, data }) }
    })
    if ('claimError' in updated && updated.claimError) return fail(updated.claimError, 409)
    if (!('row' in updated) || !updated.row) return fail('Miza je bila vmes zasedena — osveži in poskusi znova.', 409)

    // v1.188.0 (P2-14): SMS poskus SAMO ob prehodu v notified — fail-soft,
    // rezultat v reviziji in odgovoru (UI pokaže izid takoj).
    let notifyStatus: WaitlistNotifyStatus | null = null
    if (to === 'notified') {
      notifyStatus = await attemptWaitlistSms({ entryId: id, locationId: rec.locationId, phone: rec.guestPhone, guestName: rec.guestName })
    }

    const auditAction = to === 'seated' ? 'WAITLIST_SEAT' : to === 'left' ? 'WAITLIST_LEFT' : 'WAITLIST_NOTIFY'
    await writeAudit(db, { userId: user.sub, action: auditAction, entityType: 'WaitlistEntry', entityId: id, details: jstr({
          guestName: rec.guestName, partySize: rec.partySize, status: to,
          tableId: data.tableId ?? null, actualWaitMinutes: data.actualWaitMinutes ?? null,
          ...(notifyStatus ? { notifyStatus } : {}),
        }), locationId: rec.locationId })
    if (to === 'seated') {
      await publishEvent('ReservationSeated', {
        entityType: 'WaitlistEntry',
        entityId: id,
        payload: { guestName: rec.guestName, partySize: rec.partySize, tableId: data.tableId ?? null, actualWaitMinutes: data.actualWaitMinutes ?? null, by: user.name },
        // Issue #38: lokacija preverjenega vnosa čakalne vrste
        locationId: rec.locationId,
      }).catch(() => undefined)
    }
    return ok({ entry: { id: updated.row.id, status: updated.row.status, seatedAt: updated.row.seatedAt, actualWaitMinutes: updated.row.actualWaitMinutes, tableId: updated.row.tableId, notifyStatus: updated.row.notifyStatus }, ...(notifyStatus ? { notifyStatus } : {}) })
  } catch (e: unknown) {
    if (isNotFoundError(e)) return fail('Vnos ne obstaja.', 404)
    const msg = e instanceof Error ? e.message : String(e)
    return fail(`Prehod ni uspel: ${msg}`, 500)
  }
}

export async function DELETE(req: NextRequest) {
  const user = await requirePermission(req, 'reservations.manage')
  if (isResponse(user)) return user

  const url = new URL(req.url)
  const id = String(url.searchParams.get('id') || '')
  if (!id) return fail('ID vnosa je obvezen.', 400)

  const rec = await db.waitlistEntry.findUnique({ where: { id } })
  if (!rec) return fail('Vnos ne obstaja.', 404)
  const locRes = await guardResource(user, rec.locationId)
  if (locRes) return locRes

  if (isTerminalWaitlistStatus(rec.status)) {
    return fail('Zaključenega vnosa (usajen/odhod) ni mogoče brisati — ostane v zgodovini.', 409)
  }

  try {
    await db.waitlistEntry.delete({ where: { id } })
  } catch (e) {
    if (isNotFoundError(e)) return fail('Vnos ne obstaja.', 404)
    if (isForeignKeyError(e)) return fail('Vnosa ni mogoče izbrisati, ker ima povezane zapise.', 409)
    throw e
  }
  await writeAudit(db, { userId: user.sub, action: 'WAITLIST_DELETE', entityType: 'WaitlistEntry', entityId: id, details: jstr({ guestName: rec.guestName, partySize: rec.partySize, status: rec.status }), locationId: rec.locationId })
  return ok({ deleted: id })
}
