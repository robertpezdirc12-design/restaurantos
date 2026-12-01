/**
 * v1.242.0 (PRIMERJAVA-VMESNIKOV-2026 §16 I C — založni val): SKUPNI MOTOR
 * SERIJSKIH ALOKACIJ ZA ODPAD IN INVENTURO.
 *
 * Najdba raziskave: FEFO razporeditev po serijah (InventoryBatch +
 * StockBatchAllocation) je živela SAMO v prodajni poti (deductStockForOrderTx,
 * izdaja računa). Odpad je odšteval AGREGAT (InventoryItem.quantity) brez da bi
 * se katera koli serija dekrementirala — serijski ledger je ostajal stale:
 * quantityRemaining je kazal fantomsko zalogo, FEFO je rezerviral serije, ki
 * fizično ni več bilo, sledljivost lot-a (HACCP / odpoklic) pa je imela luknjo
 * natanko pri odpadu — tam, kjer je najpomembnejša (pokvarjena pošiljka!).
 *
 * Ta lib je namensko LOČEN od prodajnega inline motorja (src/lib/inventory.ts):
 * prodajna pot je bit-za-bit preizkušena (Task 32-c CAS lekcije) in se je ne
 * dotikamo; odpad/inventura pa potrebujejo ista pravila v lažji obliki:
 *  - CAS dekrement po seriji primerja količino, lokacijo in lot-governance stanje
 *    (3 poskusi, sveže branje — hold/recall/removal ne izgubi proti staremu SELECT-u);
 *  - EXHAUSTED status prek lte-guarda (race-varno, količino je že dekrementiral CAS);
 *  - alokacijske VRSTICE (StockBatchAllocation) piše KLICATELJ ŠELE PO tem, ko
 *    obstaja StockTransaction (FK vrstni red — Task 32-c kritični popravek).
 *
 * Čista pravila:
 *  - količina <= 0 → prazna alokacija (klicatelj ima svoje validacije);
 *  - eksplicitna serija (onlyBatchId): CELA količina iz ENE serije ali napaka
 *    (delne alokacije iz izbrane serije ne obstajajo — uporabnik je izbral lot);
 *  - FEFO način: uporabne serije (usableBatchWhere — brez karantene/odpoklica/
 *    pretečenih/odstranjenih), vrstni red dialekt-determinističen;
 *  - če serij ni (ali zmanjkajo): ostanek je "untracked" — vrne se klicatelju,
 *    ki ga Izrecno zapiše v note (vrzel je VIDNA, ne skrita — vzorec Issue #52).
 */

import type { Prisma } from '@prisma/client'
import { num } from '@/lib/map'
import {
  lotGovernanceColumnsReady,
  usableBatchWhere,
  usableBatchWhereLegacy,
  sortUsableFefo,
  BATCH_SELECT_FULL,
  BATCH_SELECT_LEGACY,
  BATCH_STATUS,
} from '@/lib/lot-governance'

type Tx = Prisma.TransactionClient

const r3 = (n: number) => Math.round(n * 1000) / 1000

/** Toleranca za "količina je nič" (Decimal(12,3) domena — 0,0005). */
export const BATCH_QTY_EPSILON = 0.0005

export interface BatchAllocation {
  batchId: string
  /** količina, odvzeta iz serije (pozitivna, 3 decimalki) */
  alloc: number
  /** status serije PO dekrementu (EXHAUSTED pomeni, da je klicatelj dolžan zapisati flip) */
  statusAfter: string
}

export interface BatchAllocateResult {
  /** uspešne alokacije (batch dekrementiran); alokacijske vrstice piše klicatelj */
  allocations: BatchAllocation[]
  /** količina, ki je ostala BREZ serije (ni serij / zmanjkale so / CAS izpad) */
  untracked: number
}

export class ExplicitBatchError extends Error {
  status: number
  constructor(message: string, status = 409) {
    super(message)
    this.status = status
  }
}

/**
 * Alokcija količine po serijah artikla — FEFO ali izrecna serija.
 *
 * @param tx        transakcija klicatelja (vsa dekrementacija je v njej)
 * @param itemId    artikel zaloge
 * @param qty       količina > 0 (že validirana na 3 decimalki)
 * @param opts.locationId preverjena lokacija zapisa/poplisa; lote druge lokacije preskoči
 * @param opts.onlyBatchId izrecna serija: cela količina iz nje ali ExplicitBatchError
 *                  (409 premalo/sočasno blokirana; 404 ne obstaja oziroma ni od tega
 *                  artikla/lokacije)
 *
 * NE piše StockBatchAllocation vrstic (FK na StockTransaction, ki še ne obstaja —
 * klicatelj jih zapiše po create StockTransaction, glej planForTxIds spodaj).
 */
export async function allocateBatchesTx(
  tx: Tx,
  itemId: string,
  qty: number,
  opts: { onlyBatchId?: string; locationId: string | null },
): Promise<BatchAllocateResult> {
  const want = r3(qty)
  if (!(want > BATCH_QTY_EPSILON)) return { allocations: [], untracked: 0 }

  const now = new Date()
  // tx namesto globalnega db: glej lotGovernanceColumnsReady (Prisma 7
  // libsql — globalni query med transakcijo deadlocka do timeouta).
  const lotReady = await lotGovernanceColumnsReady(tx)
  const batchSelect = {
    id: true,
    inventoryItemId: true,
    locationId: true,
    lotNumber: true,
    receivedAt: true,
    unitCost: true,
    status: true,
    quantityRemaining: true,
    expiryDate: true,
    ...(lotReady ? { removalDate: true } : {}),
  } as const

  // ── izrecna serija: celotna količina iz ene ──
  if (opts.onlyBatchId) {
    const batch = await tx.inventoryBatch.findUnique({
      where: { id: opts.onlyBatchId },
      // pre-DDL degradacija: brez removalDate stolpca teče legacy select (prodaja
      // NIKOLI ne pade na šemo — isti vzorec kot BATCH_SELECT_LEGACY).
      select: batchSelect,
    })
    if (!batch || batch.inventoryItemId !== itemId || (batch.locationId && batch.locationId !== opts.locationId)) {
      throw new ExplicitBatchError('Izbrana serija ne obstaja ali ne pripada temu artiklu oziroma lokaciji.', 404)
    }
    if (!isUsableForAllocation(batch, now, lotReady)) {
      throw new ExplicitBatchError(`Serija ${batch.lotNumber} je blokirana (karantena/odpoklic) ali pretekla — odpad iz nje ni mogoč.`, 409)
    }
    let current = batch
    let avail = Math.max(0, num(current.quantityRemaining))
    if (avail + BATCH_QTY_EPSILON < want) {
      throw new ExplicitBatchError(
        `Na seriji ${current.lotNumber} je samo ${r3(avail)} — odpad ${want} iz te serije ni mogoč. Izberi manjšo količino ali FEFO razporeditev.`,
        409,
      )
    }

    // CAS vključuje celotno izbrano stanje serije. Če se lot vmes premakne,
    // spremeni status/rok ali se količina spremeni, sveže preberemo in ponovno
    // validiramo — karantena/odpoklic ne smeta izgubiti proti staremu branju.
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await tx.inventoryBatch.updateMany({
        where: batchCasWhere(current, lotReady),
        data: { quantityRemaining: { decrement: want } },
      })
      if (res.count === 1) {
        const bNew = r3(avail - want)
        return {
          allocations: [{ batchId: current.id, alloc: want, statusAfter: bNew <= BATCH_QTY_EPSILON ? BATCH_STATUS.EXHAUSTED : current.status }],
          untracked: 0,
        }
      }

      const fresh = await tx.inventoryBatch.findUnique({ where: { id: current.id }, select: batchSelect })
      if (!fresh || fresh.inventoryItemId !== itemId || (fresh.locationId && fresh.locationId !== opts.locationId)) {
        throw new ExplicitBatchError('Izbrana serija ne obstaja več ali je bila premaknjena na drugo lokacijo.', 404)
      }
      if (fresh.locationId !== current.locationId) {
        throw new ExplicitBatchError('Izbrana serija se je med obdelavo premaknila — odpad iz nje ni mogoč.', 409)
      }
      if (!isUsableForAllocation(fresh, now, lotReady)) {
        throw new ExplicitBatchError(`Serija ${fresh.lotNumber} je bila med obdelavo blokirana ali je pretekla — odpad iz nje ni mogoč.`, 409)
      }
      current = fresh
      avail = Math.max(0, num(current.quantityRemaining))
      if (avail + BATCH_QTY_EPSILON < want) {
        throw new ExplicitBatchError(
          `Serija ${current.lotNumber} je bila sočasno izčrpana — na njej je ostalo ${r3(avail)}. Osveži in poskusi znova.`,
          409,
        )
      }
    }
    throw new ExplicitBatchError(`Serija ${current.lotNumber} ni mogla biti rezervirana (sočasen odjem) — poskusi znova.`, 409)
  }

  // ── FEFO čez uporabne serije (isti vir kot prodajna pot) ──
  const usableWhere = lotReady ? usableBatchWhere(now) : usableBatchWhereLegacy(now)
  const batchesRaw = await tx.inventoryBatch.findMany({
    where: {
      inventoryItemId: itemId,
      AND: [
        usableWhere,
        // Legacy loti brez lokacije ostanejo uporabni; serij druge lokacije ne
        // smemo knjižiti samo zato, ker imajo isti inventoryItemId.
        { OR: [{ locationId: opts.locationId }, { locationId: null }] },
      ],
    },
    select: lotReady ? { ...BATCH_SELECT_FULL, locationId: true } : { ...BATCH_SELECT_LEGACY, locationId: true },
  })
  const batches = sortUsableFefo(batchesRaw).slice(0, 50)

  const allocations: BatchAllocation[] = []
  let remaining = want

  for (const initial of batches) {
    if (remaining <= BATCH_QTY_EPSILON) break
    let current = initial
    let avail = Math.max(0, num(current.quantityRemaining))
    let alloc = Math.min(avail, remaining)
    if (alloc <= BATCH_QTY_EPSILON) continue
    let allocated = false

    // CAS po seriji primerja količino, lokacijo in governance stanje iz branja.
    // Ob trku se sveže stanje ponovno preveri; blokiran/premaknjen lot se preskoči.
    for (let attempt = 0; attempt < 3 && alloc > BATCH_QTY_EPSILON; attempt++) {
      const res = await tx.inventoryBatch.updateMany({
        where: batchCasWhere(current, lotReady),
        data: { quantityRemaining: { decrement: alloc } },
      })
      if (res.count === 1) {
        allocated = true
        break
      }
      const fresh = await tx.inventoryBatch.findUnique({ where: { id: current.id }, select: batchSelect })
      if (!fresh || fresh.inventoryItemId !== itemId || fresh.locationId !== current.locationId
        || (fresh.locationId && fresh.locationId !== opts.locationId)
        || !isUsableForAllocation(fresh, now, lotReady)) {
        alloc = 0
        break
      }
      current = fresh
      avail = Math.max(0, num(current.quantityRemaining))
      alloc = Math.min(avail, remaining)
    }
    // Ne odštevamo remaining: količina bo pregledno vključena enkrat v končni
    // untracked ostanek ali jo bo pokrila naslednja FEFO serija.
    if (!allocated || alloc <= BATCH_QTY_EPSILON) continue

    const bNew = r3(avail - alloc)
    allocations.push({ batchId: current.id, alloc: r3(alloc), statusAfter: bNew <= BATCH_QTY_EPSILON ? BATCH_STATUS.EXHAUSTED : current.status })
    remaining = r3(remaining - alloc)
  }

  return { allocations, untracked: remaining > BATCH_QTY_EPSILON ? r3(remaining) : 0 }
}

/** Serija mora biti še uporabna v trenutku CAS-a (ne samo ob začetnem SELECT-u). */
function isUsableForAllocation(
  batch: { status: string; expiryDate: Date | null; removalDate?: Date | null },
  now: Date,
  lotReady: boolean,
): boolean {
  const statusUsable = ['ACTIVE', 'active'].includes(batch.status || '')
  const expired = batch.expiryDate !== null && batch.expiryDate.getTime() <= now.getTime()
  const removed = lotReady && batch.removalDate != null && batch.removalDate.getTime() <= now.getTime()
  return statusUsable && !expired && !removed
}

/** CAS predicate: any governance or stock change invalidates the stale read. */
function batchCasWhere(
  batch: {
    id: string
    inventoryItemId: string
    locationId: string | null
    status: string
    quantityRemaining: unknown
    expiryDate: Date | null
    removalDate?: Date | null
  },
  lotReady: boolean,
): Prisma.InventoryBatchWhereInput {
  return {
    id: batch.id,
    inventoryItemId: batch.inventoryItemId,
    locationId: batch.locationId,
    status: batch.status,
    quantityRemaining: batch.quantityRemaining as Prisma.Decimal | number,
    expiryDate: batch.expiryDate,
    ...(lotReady ? { removalDate: batch.removalDate ?? null } : {}),
  }
}

/**
 * Zapis alokacijskih vrstic PO tem, ko obstaja StockTransaction (FK vrstni red).
 * EXHAUSTED flip je lte-guardan (race-varno — količino je že dekrementiral CAS).
 */
export async function writeBatchAllocations(
  tx: Tx,
  stockTransactionId: string,
  itemId: string,
  allocations: readonly BatchAllocation[],
): Promise<number> {
  let written = 0
  for (const a of allocations) {
    if (a.statusAfter === BATCH_STATUS.EXHAUSTED) {
      await tx.inventoryBatch.updateMany({
        where: { id: a.batchId, quantityRemaining: { lte: BATCH_QTY_EPSILON } },
        data: { status: BATCH_STATUS.EXHAUSTED },
      })
    }
    await tx.stockBatchAllocation.create({
      data: {
        id: `${stockTransactionId}-ba${written + 1}`,
        batchId: a.batchId,
        stockTransactionId,
        inventoryItemId: itemId,
        quantity: a.alloc,
      },
    })
    written += 1
  }
  return written
}

/**
 * Povratek količine na serije (reverzija odpada / priliv popisa nazaj v lot):
 *  - inkrement quantityRemaining po alokaciji (ISTI batch, ISTA količina);
 *  - EXHAUSTED → ACTIVE flip, ko lot spet zaživi (status z lte guardom — samo
 *    lot, ki ga JE ta odpad izčrpal);
 *  - blokirane serije (karantena/odpoklic) ohranijo svoj status — fizična
 *    vračila ne spreminjajo odločitve o zadržanju.
 */
export async function restoreBatchAllocations(
  tx: Tx,
  stockTransactionId: string,
): Promise<{ restored: number; batches: number }> {
  const allocs = await tx.stockBatchAllocation.findMany({
    where: { stockTransactionId },
    select: { batchId: true, quantity: true },
  })
  let restored = 0
  for (const a of allocs) {
    const q = r3(num(a.quantity))
    if (!(q > BATCH_QTY_EPSILON)) continue
    await tx.inventoryBatch.updateMany({
      where: { id: a.batchId },
      data: { quantityRemaining: { increment: q } },
    })
    // lot, ki je bil izčrpan z odvzemom, ob povratku spet zaživi
    await tx.inventoryBatch.updateMany({
      where: { id: a.batchId, status: BATCH_STATUS.EXHAUSTED, quantityRemaining: { gt: BATCH_QTY_EPSILON } },
      data: { status: BATCH_STATUS.ACTIVE },
    })
    restored = r3(restored + q)
  }
  return { restored, batches: allocs.length }
}
