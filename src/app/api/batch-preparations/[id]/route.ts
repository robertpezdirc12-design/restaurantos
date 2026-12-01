import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail, isCentralRole } from '@/lib/api'
import { guardResource } from '@/lib/tenant'
import { nid, num, jstr, r2 } from '@/lib/map'
import { batchCostPerUnit } from '@/lib/batch'
import { applyWeightedStockIncrease } from '@/lib/procurement-stock'
import { writeAudit } from '@/lib/audit-chain'
import { allocateBatchesTx, writeBatchAllocations } from '@/lib/batch-allocate'

/**
 * OPS-10 val 3 (v1.79.0) — batch lifecycle transitions.
 *
 * PATCH /api/batch-preparations/[id] { action: 'complete' | 'cancel' }
 *
 * complete (DRAFT → COMPLETED) — in ONE transaction:
 *   1. per line: CAS decrement of InventoryItem.quantity (never negative —
 *      any shortfall aborts the whole batch with 409 + missing item names);
 *   2. FEFO series allocation (InventoryBatch + StockBatchAllocation, earliest
 *      expiry first — the same pattern as the sales deduction in lib/inventory.ts);
 *   3. StockTransaction type 'BATCH_INPUT' per line (negative quantity — cannot
 *      falsely re-arm the low-stock inflow rule, which counts only positive rows);
 *   4. output item += outputQuantity with weighted-average cost + StockTransaction
 *      type 'BATCH_OUTPUT' (positive — correctly re-arms low-stock alerts);
 *   5. batch status/completedAt/outputCostPerUnit/transaction links.
 * cancel (DRAFT → CANCELLED) — status only, no stock movements.
 *
 * Pravica: inventory.manage. Audit: BATCH_COMPLETED / BATCH_CANCELLED.
 */

const r3 = (n: number) => Math.round(n * 1000) / 1000

/** Sentinel error — aborts the transaction when any input item is short. */
class BatchShortfallError extends Error {
  missing: { inventoryItemId: string; name: string; requested: number; available: number }[]
  constructor(missing: { inventoryItemId: string; name: string; requested: number; available: number }[]) {
    super('batch-shortfall')
    this.missing = missing
  }
}

class BatchRouteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission(req, 'inventory.manage')
  if (isResponse(user)) return user
  const { id } = await params

  const body = await req.json().catch(() => null)
  const action = String((body as { action?: unknown } | null)?.action || '')
  if (action !== 'complete' && action !== 'cancel') return fail('Manjka akcija (complete | cancel).', 400)

  const batch = await db.batchPreparation.findUnique({
    where: { id },
    include: { BatchPreparationLine: true, InventoryItem: { select: { id: true, name: true } } },
  })
  if (!batch) return fail('Priprava ne obstaja.', 404)
  const batchGuard = await guardResource(user, batch.locationId)
  if (batchGuard) return batchGuard
  if (batch.status !== 'DRAFT') {
    return fail(`Samo osnutek (DRAFT) je mogoče ${action === 'complete' ? 'zaključiti' : 'preklicati'} — status je "${batch.status}".`, 409)
  }

  if (action === 'cancel') {
    const cancelledAt = new Date()
    let updated: { id: string; status: string; cancelledAt: Date | null } | null
    try {
      updated = await db.$transaction(async (tx) => {
        const claim = await tx.batchPreparation.updateMany({
          where: { id, locationId: batch.locationId, status: 'DRAFT' },
          data: { status: 'CANCELLED', cancelledAt, completedByName: user.name || '' },
        })
        if (claim.count === 0) return null
        const row = await tx.batchPreparation.findUnique({ where: { id }, select: { id: true, status: true, cancelledAt: true } })
        if (!row) throw new BatchRouteError('Priprava ne obstaja.', 404)
        await writeAudit(tx, {
          userId: user.sub,
          action: 'BATCH_CANCELLED',
          entityType: 'BatchPreparation',
          entityId: id,
          details: jstr({ outputItemId: batch.outputItemId, outputQuantity: num(batch.outputQuantity) }),
          locationId: batch.locationId,
        })
        return row
      })
    } catch (e) {
      if (e instanceof BatchRouteError) return fail(e.message, e.status)
      throw e
    }
    if (!updated) return fail('Priprava ni več v osnutku (že zaključena ali preklicana).', 409)
    return ok({ batch: { id: updated.id, status: updated.status, cancelledAt: updated.cancelledAt } })
  }

  // ── complete ──
  const outputQty = num(batch.outputQuantity)
  const totalInputCost = num(batch.totalInputCost)
  const outUnitCost = batchCostPerUnit(totalInputCost, outputQty)
  const now = new Date()
  const employeeId = user.sub || null
  const employeeName = user.name || ''

  let completed: { outputTxId: string; outNewQty: number }
  try {
    completed = await db.$transaction(async (tx) => {
      // Claim pred vsakim stock write: dva vzporedna complete/cancel klica ne
      // smeta dvakrat razknjižiti istega osnutka. Claim se ob napaki rollbacka.
      const claim = await tx.batchPreparation.updateMany({
        where: { id, locationId: batch.locationId, status: 'DRAFT' },
        data: { status: 'COMPLETED', completedAt: now, completedByName: employeeName },
      })
      if (claim.count === 0) throw new BatchRouteError('Priprava je bila medtem že zaključena ali preklicana.', 409)

      // 1.–3. input lines: CAS decrement + FEFO series + StockTransaction
      for (const line of batch.BatchPreparationLine) {
        const qty = num(line.quantity)
        if (!(qty > 0)) continue
        let prev = 0
        let newQty = 0
        let unitCost = 0
        let decremented = false
        for (let attempt = 0; attempt < 5 && !decremented; attempt++) {
          const inv = await tx.inventoryItem.findUnique({
            where: { id: line.inventoryItemId },
            select: { id: true, name: true, quantity: true, costPerUnit: true, locationId: true },
          })
          if (!inv) {
            throw new BatchShortfallError([{ inventoryItemId: line.inventoryItemId, name: line.itemName || line.inventoryItemId, requested: qty, available: 0 }])
          }
          if (!isCentralRole(user) && !inv.locationId) {
            throw new BatchRouteError('Sestavina nima dodeljene lokacije — dostop zavrnjen.', 403)
          }
          if (inv.locationId && inv.locationId !== batch.locationId) {
            throw new BatchRouteError(`Sestavina "${inv.name || line.itemName}" pripada drugi lokaciji.`, 400)
          }
          prev = Math.max(0, num(inv.quantity))
          if (prev + 0.0005 < qty) {
            throw new BatchShortfallError([{ inventoryItemId: inv.id, name: inv.name || line.itemName, requested: qty, available: prev }])
          }
          unitCost = num(line.costPerUnit) || num(inv.costPerUnit)

          // CAS na svežo količino + lokacijo; če se zaloga spremeni po branju,
          // ponovi izračun/ledger iz novega stanja (ne zapisuj starega prevQty).
          const cas = await tx.inventoryItem.updateMany({
            where: { id: inv.id, quantity: inv.quantity, costPerUnit: inv.costPerUnit, locationId: inv.locationId },
            data: { quantity: { decrement: qty } },
          })
          decremented = cas.count === 1
          if (decremented) newQty = r3(prev - qty)
        }
        if (!decremented) {
          throw new BatchRouteError(`Zaloga sestavine "${line.itemName}" se je sočasno spremenila — poskusite znova.`, 409)
        }

        // Shared FEFO allocator: location scope + status/date/location CAS are
        // revalidated after every failed reservation, so a stale SELECT cannot
        // consume a lot that moved, expired, or entered quarantine/recall.
        const batchAllocation = await allocateBatchesTx(tx, line.inventoryItemId, qty, { locationId: batch.locationId })

        // FK order: StockTransaction FIRST, then allocations (P2003-safe, 32-c lesson).
        // Any quantity not covered by a valid in-scope lot remains explicitly
        // visible in the ledger instead of silently appearing tracked.
        const txId = nid()
        const inputNote = [batch.note || batch.id]
        if (batchAllocation.untracked > 0.0005) {
          inputNote.push(`Serijska alokacija: ${r3(batchAllocation.untracked)} ${line.unit} brez serije`)
        }
        await tx.stockTransaction.create({
          data: {
            id: txId,
            inventoryItemId: line.inventoryItemId,
            type: 'BATCH_INPUT',
            quantity: -qty,
            previousQty: prev,
            newQty,
            costPerUnit: unitCost,
            totalCost: r2(unitCost * qty),
            reason: 'Priprava po serijah — odjem sestavin',
            note: inputNote.join('; '),
            employeeId,
            employeeName,
          },
        })
        await writeBatchAllocations(tx, txId, line.inventoryItemId, batchAllocation.allocations)
        await tx.batchPreparationLine.update({ where: { id: line.id }, data: { inputStockTransactionId: txId } })
      }

      // 4. output receipt: quantity + weighted cost from one fresh CAS version.
      if (!(outputQty > 0)) throw new BatchRouteError('Količina izhodnega artikla mora biti pozitivna.', 400)
      const output = await tx.inventoryItem.findUnique({
        where: { id: batch.outputItemId },
        select: { id: true, name: true, quantity: true, costPerUnit: true, locationId: true },
      })
      if (!output) throw new BatchRouteError('Izhodni artikel ne obstaja več.', 409)
      if (!isCentralRole(user) && !output.locationId) {
        throw new BatchRouteError('Izhodni artikel nima dodeljene lokacije — dostop zavrnjen.', 403)
      }
      if (output.locationId && output.locationId !== batch.locationId) {
        throw new BatchRouteError('Izhodni artikel pripada drugi lokaciji kot priprava.', 400)
      }
      const outputStock = await applyWeightedStockIncrease(tx, {
        inventoryItemId: output.id,
        quantity: outputQty,
        unitCost: outUnitCost,
        locationId: output.locationId,
        receivedAt: now,
      })
      if (outputStock.kind === 'missing') throw new BatchRouteError('Izhodni artikel ne obstaja več.', 409)
      if (outputStock.kind === 'foreign_location') throw new BatchRouteError('Izhodni artikel je bil med pripravo premaknjen z lokacije.', 409)
      if (outputStock.kind === 'contended') throw new BatchRouteError('Zaloga izhodnega artikla se je sočasno spremenila — poskusite znova.', 409)
      const outPrev = outputStock.previousQty
      const outNewQty = outputStock.newQty

      const outputTxId = nid()
      await tx.stockTransaction.create({
        data: {
          id: outputTxId,
          inventoryItemId: output.id,
          type: 'BATCH_OUTPUT',
          quantity: outputQty,
          previousQty: outPrev,
          newQty: outNewQty,
          costPerUnit: outUnitCost,
          totalCost: r2(outUnitCost * outputQty),
          reason: 'Priprava po serijah — prijem izdelka',
          note: batch.note || batch.id,
          employeeId,
          employeeName,
        },
      })

      // 5. batch record
      await tx.batchPreparation.update({
        where: { id: batch.id },
        data: {
          status: 'COMPLETED',
          completedAt: now,
          completedByName: employeeName,
          outputCostPerUnit: outUnitCost,
          outputStockTransactionId: outputTxId,
        },
      })
      return { outputTxId, outNewQty }
    })
  } catch (e) {
    if (e instanceof BatchShortfallError) {
      return fail(
        `Zaloga ni dovolj za pripravo — manjka: ${e.missing.map((m) => `${m.name} (potrebno ${m.requested}, na zalogi ${m.available})`).join(', ')}.`,
        409,
        )
    }
    if (e instanceof BatchRouteError) return fail(e.message, e.status)
    throw e
  }

  await writeAudit(db, {
    userId: user.sub,
    action: 'BATCH_COMPLETED',
    entityType: 'BatchPreparation',
    entityId: batch.id,
    details: jstr({ outputItemId: batch.outputItemId, outputQuantity: outputQty, outputCostPerUnit: outUnitCost, totalInputCost, outputStockTransactionId: completed.outputTxId, lines: batch.BatchPreparationLine.length }),
    locationId: batch.locationId,
  })

  return ok({
    batch: {
      id: batch.id,
      status: 'COMPLETED',
      completedAt: now,
      outputQuantity: outputQty,
      outputCostPerUnit: outUnitCost,
      outputNewQty: completed.outNewQty,
      outputStockTransactionId: completed.outputTxId,
    },
  })
}
