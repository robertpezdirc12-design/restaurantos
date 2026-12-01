import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail } from '@/lib/api'
import { guardResource } from '@/lib/tenant'
import { nid, num, jstr, r2 } from '@/lib/map'
import { slCount, fmtNumSI } from '@/lib/fmt'
import { publishEvent } from '@/lib/events'
import { pushEvent } from '@/lib/push'
import { writeAudit } from '@/lib/audit-chain'
import { applyTransferStockDecrease } from '@/lib/procurement-stock'
import { lotGovernanceColumnsReady, isActiveStatus } from '@/lib/lot-governance'
import { transferTablesReady } from '@/lib/transfer-schema'
import { TransferError, TRF_TX_OUT, transferDto, r3, type TrfRow } from '@/lib/stock-transfer'
import type { Prisma } from '@prisma/client'

/**
 * Issue #8 (P2, v1.116.0) — ODPREMNICA medlokacijskega prenosa.
 *
 * POST /api/transfers/[id]/dispatch  { note? }
 *   DRAFT → DISPATCHED. V ENI transakciji ( rollback celote!):
 *     1. ANCHOR na vrstici IZVORNE lokacije (vzorec #63 — serializira sočasne
 *        odpremitve/zaloge za isto lokacijo);
 *     2. CAS na status (updateMany where status DRAFT) — dvojni klik/sočasnost
 *        → 409 'Prenos je medtem že odpremljen.', BREZ knjiženja;
 *     3. per vrstica: svež item read v TX in CAS na količino + lokacijo
 *        (premik/sočasni pisec → sveže branje in retry ≤3); zaloga < requested
 *        vrne 409 z dejansko razpoložljivostjo;
 *     4. serija: svež batch read in CAS na količino, lokacijo, status, rok ter
 *        removalDate (če je migriran); DRAFT po karanteni/odpoklicu/premiku/
 *        poteku ne more odpreti blokirane serije; pomanjkanje → 409 rollback;
 *        izčrpana serija → EXHAUSTED (SAMO ACTIVE → nikoli karantena);
 *     5. StockTransaction TRF_TX_OUT (podpisana NEGATIVNA) — ledger ≡ DB:
 *        previousQty/newQty iz uspešno CAS-ane sveže vrstice (brez ranljivega
 *        branja po zapisu, ki bi lahko zajelo naslednjega pisca),
 *        FK-varni vrstni red: StockTransaction NAJPREJ → šele nato
 *        StockBatchAllocation (Task 32-c lekcija);
 *     6. audit TRANSFER_DISPATCHED (števci, ne vrstice).
 *   Po TX (fail-soft, ne podre odpremnice): publishEvent StockChanged na
 *   IZVORNI lokaciji + push TRANSFER_DISPATCHED vodstvu/skladišču CILJNE
 *   lokacije (blago je v tranzitu — prejemnik ve, da ga čaka prevzem).
 *
 * Pravica: inventory.manage + guardResource(from). PRE-DDL: 503 (graceful).
 */

const DISPATCH_NOTE_MAX = 500

/** sočasna odpremitev (CAS izgubil) — 409, brez dvojnega knjiženja */
class ConcurrentDispatchError extends Error {
  constructor() {
    super('Prenos je medtem že odpremljen.')
  }
}

/** premalo zaloge (ime artikla + dejanska razpoložljivost) — 409 */
class InsufficientStockError extends Error {
  constructor(itemName: string, available: number) {
    super(`Premalo zaloge za "${itemName}" (na voljo ${r3(available)}).`)
  }
}

/** serija ne pokrije količine (STROGO — ne podpremo čez serijo) — 409 */
class InsufficientBatchError extends Error {
  constructor(itemName: string, lotNumber: string, available: number) {
    super(`Serija ${lotNumber} za "${itemName}" ne pokrije prenosa (na voljo ${r3(available)}).`)
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requirePermission(req, 'inventory.manage')
  if (isResponse(user)) return user
  if (!(await transferTablesReady())) {
    return fail('Prenosi čakajo na shemsko migracijo (Enterprise → Shema migracije → stock-transfers).', 503)
  }
  const { id } = await ctx.params

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return fail('Neveljavno telo zahtevka.', 400)
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, DISPATCH_NOTE_MAX) : ''

  const transfer = await db.stockTransfer.findUnique({
    where: { id },
    include: { items: { orderBy: { createdAt: 'asc' } } },
  })
  if (!transfer) return fail('Prenos ne obstaja.', 404)

  // odpošilja SAMO izvorna lokacija (prejemnik ne more dvigniti tuje zaloge)
  const guarded = await guardResource(user, transfer.fromLocationId)
  if (guarded) return guarded

  // dvojni klik / napačno stanje → 409 BREZ mutacije (termin DRAFT velja)
  if (transfer.status !== 'DRAFT') {
    return fail('Prenos ni v stanju osnutka.', 409)
  }

  const now = new Date()
  let totalQty = 0
  let totalCost = 0

  try {
    const updated = await db.$transaction(async (tx) => {
      // 1. ANCHOR na vrstici IZVORNE lokacije (#63): SQLite pridabi izključni
      //    pisljivi zaklep, PostgreSQL vrstični zaklep — serializira sočasne
      //    odpremitve prodaje/odpisa za isto lokacijo.
      const anchor = await tx.location.updateMany({ where: { id: transfer.fromLocationId }, data: { updatedAt: now } })
      if (anchor.count === 0) throw new TransferError('Izvorna lokacija ne obstaja.', 404)

      // 2. CAS na status: uspe samo iz DRAFT — sočasni dvojni klik izgubi,
      //    nič se NE knjiži dvakrat (rollback celote)
      const cas = await tx.stockTransfer.updateMany({
        where: { id: transfer.id, status: 'DRAFT' },
        data: { status: 'DISPATCHED', dispatchedAt: now, dispatchedById: user.sub },
      })
      if (cas.count === 0) throw new ConcurrentDispatchError()

      let lotGovernanceReady: boolean | null = null
      for (const line of transfer.items) {
        const requested = r3(num(line.requestedQty))
        if (requested <= 0) continue

        // 3. CAS helper ponovno prebere sveže stanje ob trku; previous/newQty
        // vrne iz natanko tiste količine/cene/lokacije, ki je bila odšteta.
        const itemStock = await applyTransferStockDecrease(tx, {
          inventoryItemId: line.inventoryItemId,
          quantity: requested,
          locationId: transfer.fromLocationId,
        })
        if (itemStock.kind === 'missing') throw new TransferError('Artikel ne obstaja več.', 409)
        if (itemStock.kind === 'foreign_location') {
          throw new TransferError('Artikel je bil med odpremo premaknjen z izvorne lokacije.', 409)
        }
        if (itemStock.kind === 'insufficient') {
          throw new InsufficientStockError(itemStock.inventoryName, itemStock.available)
        }
        if (itemStock.kind === 'contended') {
          throw new TransferError(`Zaloga artikla "${itemStock.inventoryName}" se je sočasno spremenila — poskusite znova.`, 409)
        }
        const itemId = line.inventoryItemId
        const itemName = itemStock.inventoryName
        const prevQty = itemStock.previousQty
        const newQty = itemStock.newQty

        // 5. StockTransaction — previous/newQty iz istega CAS-stanja, ki je
        // uspešno odšteto; poznejši vzporedni prejem ne pokvari ledger verige.
        const unitCost = line.unitCost != null ? r2(num(line.unitCost)) : r2(itemStock.costPerUnit)
        const lineCost = r2(unitCost * requested)
        totalQty = r3(totalQty + requested)
        totalCost = r2(totalCost + lineCost)

        // FK-varni vrstni red (Task 32-c): StockTransaction NAJPREJ —
        // alokacija ima FK nase in bi brez nje padla CELA transakcija
        const txId = nid()
        await tx.stockTransaction.create({
          data: {
            id: txId,
            inventoryItemId: itemId,
            type: TRF_TX_OUT,
            quantity: -requested,
            previousQty: prevQty,
            newQty,
            costPerUnit: unitCost,
            totalCost: lineCost,
            reason: `Medlokacijski prenos ${transfer.transferNumber}`,
            note: line.note || itemName,
            supplierDoc: transfer.transferNumber,
            employeeId: user.sub,
            employeeName: user.name,
          },
        })

        // 4. serija izvora: draft je lahko nastal pred karanteno/odpoklicem,
        //    premikom ali pretekom. Ob dejanski odpremi zato še enkrat
        //    preverimo trenutno uporabnost in jo vključimo v količinski CAS.
        if (line.batchId) {
          if (lotGovernanceReady === null) lotGovernanceReady = await lotGovernanceColumnsReady(tx)
          const batchSelect = {
            id: true,
            inventoryItemId: true,
            locationId: true,
            lotNumber: true,
            quantityRemaining: true,
            status: true,
            expiryDate: true,
            ...(lotGovernanceReady ? { removalDate: true } : {}),
          } as const
          const initialBatch = await tx.inventoryBatch.findUnique({ where: { id: line.batchId }, select: batchSelect })
          if (!initialBatch) throw new TransferError('Serija ne obstaja več.', 409)
          let batch = initialBatch

          const assertBatchUsable = (candidate: typeof batch) => {
            if (candidate.inventoryItemId !== line.inventoryItemId) {
              throw new TransferError('Serija ne pripada več artiklu postavke.', 409)
            }
            if (candidate.locationId != null && candidate.locationId !== transfer.fromLocationId) {
              throw new TransferError('Serija ni več na izvorni lokaciji.', 409)
            }
            if (!isActiveStatus(candidate.status)) {
              throw new TransferError('Serija je blokirana ali ni več aktivna.', 409)
            }
            if (candidate.expiryDate && candidate.expiryDate.getTime() <= now.getTime()) {
              throw new TransferError('Serija je pretečena in je ni mogoče odpremiti.', 409)
            }
            const removalDate = 'removalDate' in candidate ? candidate.removalDate : null
            if (removalDate && removalDate.getTime() <= now.getTime()) {
              throw new TransferError('Serija je po datumu odstranitve in je ni mogoče odpremiti.', 409)
            }
          }

          let batchOk = false
          let batchAvail = 0
          for (let attempt = 0; attempt < 3 && !batchOk; attempt++) {
            assertBatchUsable(batch)
            batchAvail = r3(Math.max(0, num(batch.quantityRemaining)))
            if (requested > batchAvail + 0.0005) {
              throw new InsufficientBatchError(itemName, batch.lotNumber, batchAvail)
            }

            const batchCasWhere: Prisma.InventoryBatchWhereInput = {
              id: batch.id,
              inventoryItemId: batch.inventoryItemId,
              locationId: batch.locationId,
              quantityRemaining: batch.quantityRemaining,
              status: batch.status,
              expiryDate: batch.expiryDate,
              ...(lotGovernanceReady && 'removalDate' in batch ? { removalDate: batch.removalDate } : {}),
            }
            const res = await tx.inventoryBatch.updateMany({
              where: batchCasWhere,
              data: { quantityRemaining: { decrement: requested } },
            })
            if (res.count === 1) {
              batchOk = true
              break
            }

            const fresh = await tx.inventoryBatch.findUnique({ where: { id: batch.id }, select: batchSelect })
            if (!fresh) throw new TransferError('Serija ne obstaja več.', 409)
            batch = fresh
          }
          if (!batchOk) {
            assertBatchUsable(batch)
            batchAvail = r3(Math.max(0, num(batch.quantityRemaining)))
            if (requested > batchAvail + 0.0005) {
              throw new InsufficientBatchError(itemName, batch.lotNumber, batchAvail)
            }
            throw new TransferError(`Stanje serije ${batch.lotNumber} se je sočasno spremenilo — poskusite znova.`, 409)
          }

          // izčrpana serija → EXHAUSTED (SAMO iz ACTIVE/legacy 'active' —
          // karantena/odpoklic NISTA nikoli prekinjena; inventory.ts 328-334)
          await tx.inventoryBatch.updateMany({
            where: { id: batch.id, quantityRemaining: { lte: 0.0005 }, status: { in: ['ACTIVE', 'active'] } },
            data: { status: 'EXHAUSTED' },
          })

          // FK-varno: alokacija ZA StockTransaction
          await tx.stockBatchAllocation.create({
            data: { id: nid(), batchId: batch.id, stockTransactionId: txId, inventoryItemId: itemId, quantity: requested },
          })
        }

        // vrstica: odpremljena količina (opomba ostane — dodamo tisto iz telesa)
        await tx.stockTransferItem.update({
          where: { id: line.id },
          data: {
            dispatchedQty: requested,
            ...(note ? { note: line.note ? `${line.note} · ${note}` : note } : {}),
          },
        })
      }

      // 6. audit (števci — brez vrstic/PII)
      await writeAudit(tx, {
        userId: user.sub,
        action: 'TRANSFER_DISPATCHED',
        entityType: 'StockTransfer',
        entityId: transfer.id,
        details: jstr({
          transferNumber: transfer.transferNumber,
          lines: transfer.items.length,
          totalQty,
          totalCost,
          toLocationId: transfer.toLocationId,
          note,
        }),
        locationId: transfer.fromLocationId,
      })

      return tx.stockTransfer.findUnique({
        where: { id: transfer.id },
        include: { items: { orderBy: { createdAt: 'asc' } }, _count: { select: { items: true } } },
      })
    })

    if (!updated) return fail('Prenos ne obstaja.', 404)

    // fail-soft dogodki (NE podrejo odpremnice)
    await publishEvent('StockChanged', {
      entityType: 'StockTransfer',
      entityId: transfer.id,
      payload: {
        transferNumber: transfer.transferNumber,
        fromLocationId: transfer.fromLocationId,
        toLocationId: transfer.toLocationId,
        totalQty,
        by: user.name,
        cause: 'transfer_dispatch',
        locationId: transfer.fromLocationId,
      },
      locationId: transfer.fromLocationId,
    }).catch(() => undefined)

    // push: vodstvo/skladišče CILJNE lokacije (blago je v tranzitu)
    void pushEvent(
      'TRANSFER_DISPATCHED',
      {
        title: 'Prenos odpremljen',
        body: `${transfer.transferNumber} · ${slCount(transfer.items.length, 'postavka')} · skupaj ${fmtNumSI(totalQty, { max: 3 })}`,
        url: '/dashboard?tab=prenosi',
        tag: `transfer-dispatched-${transfer.id}`,
      },
      { roles: ['manager', 'warehouse'], locationId: transfer.toLocationId },
    )

    return ok({ transfer: transferDto(updated as TrfRow) })
  } catch (e) {
    if (e instanceof ConcurrentDispatchError) return fail(e.message, 409)
    if (e instanceof InsufficientStockError) return fail(e.message, 409)
    if (e instanceof InsufficientBatchError) return fail(e.message, 409)
    if (e instanceof TransferError) return fail(e.message, e.status)
    throw e
  }
}
