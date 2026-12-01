import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail } from '@/lib/api'
import { nid, num } from '@/lib/map'
import { writeAudit } from '@/lib/audit-chain'
import { lotGovernanceColumnsReady, BATCH_STATUS } from '@/lib/lot-governance'
import { publishEvent } from '@/lib/events'
import { guardResource } from '@/lib/tenant'

/**
 * Issue #15 (P1, v1.105.0) — IZRECNA sprostitev karantene (reverzibilna blokada).
 *
 * POST /api/inventory/batches/[id]/release { note }
 *  - samo QUARANTINE → ACTIVE (RECALLED je terminalen → 409);
 *  - razlog (note) ≥ 10 znakov OBVEZEN (kdo/kdaj/zakaj — izrecna odobritev,
 *    NIKOLI tiha razveljavitev blokade);
 *  - pravica: inventory.manage + lokacijska izolacija;
 *  - audit (hash-chain) z izhodiščno blokado + EventLog LOT_RELEASED;
 *  - pre-DDL: 503.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission(req, 'inventory.manage')
  if (isResponse(user)) return user
  const { id } = await params

  if (!(await lotGovernanceColumnsReady())) {
    return fail('Lot governance shema še ni aplicirana — konzola Enterprise → Shema migracije → lot-governance.', 503)
  }

  const body = await req.json().catch(() => null)
  const b = (body || {}) as Record<string, unknown>
  const note = String(b.note || '').trim()
  if (note.length < 10) return fail('Razlog sprostitve je obvezen (vsaj 10 znakov).', 400)

  const batch = await db.inventoryBatch.findUnique({
    where: { id },
    select: { id: true, lotNumber: true, status: true, locationId: true, inventoryItemId: true, quantityRemaining: true, holdReason: true, holdAt: true, holdById: true, holdRef: true, releaseAt: true, releaseById: true, releaseNote: true, InventoryItem: { select: { name: true, locationId: true } } },
  })
  if (!batch) return fail('Serija ne obstaja.', 404)
  if (batch.locationId && batch.InventoryItem?.locationId && batch.locationId !== batch.InventoryItem.locationId) {
    return fail('Lokacija serije in artikla se ne ujemata — najprej uskladi zalogo.', 409)
  }
  const resourceLocationId = batch.locationId ?? batch.InventoryItem?.locationId ?? null
  const scope = await guardResource(user, resourceLocationId)
  if (scope) return scope
  const st = (batch.status || '').toUpperCase()
  if (st === BATCH_STATUS.RECALLED) {
    return fail('Odpoklic je terminalen — sprostitev ni mogoča (odstranitev skozi odpis).', 409)
  }
  if (st !== BATCH_STATUS.QUARANTINE) {
    return fail('Serija ni v karanteni — nič za sprostiti.', 409)
  }

  const now = new Date()
  const nextStatus = num(batch.quantityRemaining) <= 0.0005 ? BATCH_STATUS.EXHAUSTED : BATCH_STATUS.ACTIVE
  const changed = await db.$transaction(async (tx) => {
    const updated = await tx.inventoryBatch.updateMany({
      where: {
        id,
        inventoryItemId: batch.inventoryItemId,
        InventoryItem: { is: { locationId: batch.InventoryItem?.locationId ?? null } },
        locationId: batch.locationId,
        status: batch.status,
        quantityRemaining: batch.quantityRemaining,
        holdReason: batch.holdReason,
        holdAt: batch.holdAt,
        holdById: batch.holdById,
        holdRef: batch.holdRef,
        releaseAt: batch.releaseAt,
        releaseById: batch.releaseById,
        releaseNote: batch.releaseNote,
      },
      data: {
        status: nextStatus,
        releaseAt: now,
        releaseById: user.sub,
        releaseNote: note.slice(0, 500),
      },
    })
    if (updated.count !== 1) return false

    await writeAudit(tx, {
      userId: user.sub,
      action: 'BATCH_RELEASED',
      entityType: 'InventoryBatch',
      entityId: id,
      details: JSON.stringify({
        lotNumber: batch.lotNumber,
        itemName: batch.InventoryItem?.name,
        quantityRemaining: num(batch.quantityRemaining),
        releaseNote: note.slice(0, 480),
        hold: { reason: batch.holdReason, at: batch.holdAt, by: batch.holdById, ref: batch.holdRef },
      }),
      locationId: resourceLocationId,
    })
    return true
  })
  if (!changed) return fail('Serija se je med sprostitvijo spremenila — osveži in poskusi znova.', 409)

  await publishEvent('LOT_RELEASED', {
    entityType: 'InventoryBatch',
    entityId: id,
    payload: { lotNumber: batch.lotNumber, status: nextStatus, note: note.slice(0, 200), by: user.name || user.sub },
    locationId: resourceLocationId,
  })

  return ok({ id, status: nextStatus, releaseAt: now, releaseById: user.sub })
}
