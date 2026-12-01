import { describe, expect, test } from 'bun:test'
import { db } from '../src/lib/db'
import { assertDevDatabase, sweepTestFixtures, TEST_PREFIXES, type SweepResult } from './helpers/fixture-sweep'

/**
 * Task 58 — regresija za počistnik testnih fiksur (tests/helpers/fixture-sweep.ts).
 *
 * Ozadje: crashani testni teki (kill pred afterAll) pustijo fiksature z id-predpono
 * v dev SQLite; javni /api/auth/locations jih izpiše na prijavnem zaslonu
 * (opazovano: 25× "rp1-Lokacija"). Počistnik je samoceljiv — vsak DB-backed test
 * poganja pre-sweep svoje predpone; ta datoteka preverja njegovo pravilnost:
 *  - briše IZKLJUČNO vrstice s testno predpono (tudi aplikacijsko ustvarjene
 *    otroke testnih lokacij po locationId),
 *  - realni podatki (lokacije brez testnih predpon) ostanejo nedotaknjeni,
 *  - ključavnica zavrne oddaljeno bazo (DATABASE_URL brez "file:").
 * Testne fiksature te datoteke uporabljajo lastno predpono `sweep58-` in jih
 * počistnik pobere še v primeru crasha tega teka (samo-celjivost).
 */

const P = 'sweep58-'
const RUN = Date.now().toString(36)

async function seedJunk(): Promise<void> {
  const locId = `${P}loc-${RUN}`
  await db.location.create({ data: { id: locId, name: `${P}Lokacija`, code: `SW58-${RUN.toUpperCase()}` } })
  const menu = await db.menu.create({ data: { id: `${P}menu-${RUN}`, name: `${P}Meni`, locationId: locId } })
  const cat = await db.category.create({ data: { id: `${P}cat-${RUN}`, name: `${P}Kategorija`, menuId: menu.id } })
  await db.menuItem.create({ data: { id: `${P}mi-${RUN}`, name: `${P}Jed`, price: 5, categoryId: cat.id } })
  await db.table.create({ data: { id: `${P}tbl-${RUN}`, number: 987654, locationId: locId } })
  const emp = await db.employee.create({
    data: { id: `${P}emp-${RUN}`, name: `${P}Natakar`, email: `${P}emp-${RUN}@test.local`, role: 'waiter', status: 'active', sessionVersion: 0, locationId: locId, pin: '99581', pinLookup: `${P}pl-${RUN}` },
  })
  const order = await db.order.create({
    data: { id: `${P}ord-${RUN}`, orderNumber: 987654, locationId: locId, tableId: null, status: 'open', paymentStatus: 'unpaid', subtotal: 0, tax: 0, total: 0 },
  })
  await db.orderItem.create({
    data: { id: `${P}itm-${RUN}`, orderId: order.id, menuItemId: `${P}mi-${RUN}`, quantity: 1, price: 5, vatRate: 22, vatAmount: 0, menuItemName: `${P}Jed`, status: 'pending', voided: false },
  })
  void emp
}

/** locationId otrok z aplikacijskim (naključnim) id-jem — pokaže odkleni prehod. */
async function seedAppChildAtTestLocation(): Promise<string> {
  const locId = `${P}loc-${RUN}`
  // DeliveryZone nosi locationId (schema) in ima v testih samodejni id
  // namenoma id BREZ testne predpone (kot aplikacijska koda) — čisti ga odkleni prehod po locationId
  const id = `${RUN}-auto-${Math.random().toString(36).slice(2, 8)}`
  await db.deliveryZone.create({ data: { id, name: `${P}Cona`, locationId: locId } })
  return id
}

async function countRealLocations(): Promise<number> {
  const all = await db.location.findMany({ select: { id: true } })
  return all.filter((l) => !TEST_PREFIXES.some((p) => l.id.startsWith(p))).length
}

describe('fixture-sweep — Task 58 (higiena testnih fiksur)', () => {
  test('briše vse fiksature s predpono, vključno z aplikacijskimi otroki testne lokacije', async () => {
    await seedJunk()
    const autoChildId = await seedAppChildAtTestLocation()

    // fiksature res obstajajo
    expect(await db.location.count({ where: { id: { startsWith: P } } })).toBe(1)
    expect(await db.menuItem.count({ where: { id: { startsWith: P } } })).toBe(1)
    expect(await db.deliveryZone.count({ where: { id: autoChildId } })).toBe(1)

    const res: SweepResult = await sweepTestFixtures(db, [P])

    expect(res.remainingLocations).toBe(0)
    expect(await db.location.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.menu.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.category.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.menuItem.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.table.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.employee.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.order.count({ where: { id: { startsWith: P } } })).toBe(0)
    expect(await db.orderItem.count({ where: { id: { startsWith: P } } })).toBe(0)
    // aplikacijski otrok (id brez predpone, locationId s predpono) je prav tako izbrisan
    expect(await db.deliveryZone.count({ where: { id: autoChildId } })).toBe(0)
  })

  test('starši z nid() otroki se počistijo po lokacijskem prehodu brez FK šuma', async () => {
    await sweepTestFixtures(db, [P])
    const locId = `${P}loc-deferred-${RUN}`
    await db.location.create({ data: { id: locId, name: `${P}Deferred`, code: `SW58D-${RUN.toUpperCase()}` } })

    // Nid()-lot na nid()-artiklu: InventoryItem mora počakati, da lokacijski
    // prehod izbriše lot. Drugi artikel pokriva odloženi ID-prehod (ID s predpono,
    // a brez locationId), prvi pa pozni FIELD_SWEEP po name.
    const nameOnlyItemId = `auto-sweep58-name-${RUN}`
    const idOnlyItemId = `${P}item-id-${RUN}`
    await db.inventoryItem.create({ data: { id: nameOnlyItemId, name: `${P}name-item-${RUN}`, unit: 'kg', locationId: null } })
    await db.inventoryItem.create({ data: { id: idOnlyItemId, name: `id-item-${RUN}`, unit: 'kg', locationId: null } })
    const batchIds = [`auto-sweep58-batch-name-${RUN}`, `auto-sweep58-batch-id-${RUN}`]
    for (const [index, inventoryItemId] of [nameOnlyItemId, idOnlyItemId].entries()) {
      await db.inventoryBatch.create({
        data: {
          id: batchIds[index]!, inventoryItemId, locationId: locId,
          lotNumber: `SW58D-${RUN}-${index}`, receivedAt: new Date(),
          quantityInitial: 5, quantityRemaining: 5, unit: 'kg',
        },
      })
    }
    const preparationId = `auto-sweep58-prep-${RUN}`
    const preparationLineId = `auto-sweep58-prepline-${RUN}`
    await db.batchPreparation.create({
      data: {
        id: preparationId, locationId: locId, outputItemId: nameOnlyItemId,
        outputQuantity: 1, outputUnit: 'kg',
      },
    })
    await db.batchPreparationLine.create({
      data: { id: preparationLineId, preparationId, inventoryItemId: idOnlyItemId, quantity: 1, costPerUnit: 1 },
    })
    const wasteId = `auto-sweep58-waste-${RUN}`
    await db.wasteRecord.create({
      data: {
        id: wasteId, locationId: locId, inventoryItemId: nameOnlyItemId, quantity: 1,
        unit: 'kg', reason: 'sweep regression', costPerUnit: 1, totalCost: 1,
      },
    })

    // PO/GRN z nid() ID-ji so locacijski otroci dobavitelja, ne pa ID kandidati.
    const supplierId = `${P}supplier-deferred-${RUN}`
    const poId = `auto-sweep58-po-${RUN}`
    const grnId = `auto-sweep58-grn-${RUN}`
    await db.supplier.create({ data: { id: supplierId, name: `SW58 Supplier ${RUN}`, code: `SW58-${RUN}` } })
    await db.purchaseOrder.create({
      data: {
        id: poId, poNumber: `PO-SW58-${RUN}`, supplierId, status: 'draft', locationId: locId,
        subtotal: 0, vatAmount: 0, totalAmount: 0,
      },
    })
    await db.goodsReceipt.create({
      data: { id: grnId, grnNumber: `GRN-SW58-${RUN}`, purchaseOrderId: poId, supplierId, locationId: locId },
    })

    // StaffShift z nid() ID-jem blokira Employee, dokler ga lokacijski prehod ne odstrani.
    const employeeId = `${P}employee-deferred-${RUN}`
    const shiftId = `auto-sweep58-shift-${RUN}`
    await db.employee.create({
      data: {
        id: employeeId, name: `SW58 Employee ${RUN}`, email: `${employeeId}@test.local`,
        role: 'staff', status: 'active', sessionVersion: 0, pin: `${P}pin-${RUN}`,
      },
    })
    await db.staffShift.create({
      data: { id: shiftId, employeeId, shiftDate: new Date(), startTime: '10:00', endTime: '16:00', locationId: locId },
    })

    // Organization je prepoznana samo po slug; Brand/Property samo po ID-ju.
    const organizationId = `auto-sweep58-org-${RUN}`
    const brandId = `${P}brand-deferred-${RUN}`
    const propertyId = `${P}property-deferred-${RUN}`
    await db.organization.create({
      data: { id: organizationId, name: `SW58 Organization ${RUN}`, slug: `${P}org-slug-${RUN}` },
    })
    await db.brand.create({ data: { id: brandId, organizationId, name: `SW58 Brand ${RUN}` } })
    await db.property.create({ data: { id: propertyId, brandId, name: `SW58 Property ${RUN}` } })

    const res = await sweepTestFixtures(db, [P])

    expect(res.errors).toEqual([])
    expect(res.remainingLocations).toBe(0)
    expect(await db.inventoryItem.count({ where: { id: { in: [nameOnlyItemId, idOnlyItemId] } } })).toBe(0)
    expect(await db.inventoryBatch.count({ where: { id: { in: batchIds } } })).toBe(0)
    expect(await db.batchPreparation.count({ where: { id: preparationId } })).toBe(0)
    expect(await db.batchPreparationLine.count({ where: { id: preparationLineId } })).toBe(0)
    expect(await db.wasteRecord.count({ where: { id: wasteId } })).toBe(0)
    expect(await db.supplier.count({ where: { id: supplierId } })).toBe(0)
    expect(await db.purchaseOrder.count({ where: { id: poId } })).toBe(0)
    expect(await db.goodsReceipt.count({ where: { id: grnId } })).toBe(0)
    expect(await db.employee.count({ where: { id: employeeId } })).toBe(0)
    expect(await db.staffShift.count({ where: { id: shiftId } })).toBe(0)
    expect(await db.property.count({ where: { id: propertyId } })).toBe(0)
    expect(await db.brand.count({ where: { id: brandId } })).toBe(0)
    expect(await db.organization.count({ where: { id: organizationId } })).toBe(0)
  })

  test('faza 0b: API-račun (nid() id) na testnem naročilu NE povzroča P2003 šuma (Receipt.orderId Restrict)', async () => {
    // Natančno vzorec issue19 G1 (fiskalni storno): naročilo z id-predpono +
    // račun, ustvarjen prek API-ja — nid() id BREZ predpone (predpona živi v
    // locationId). Receipt.orderId je OBAVEZEN FK z onUpdate: Restrict (onDelete
    // privzeto Restrict, ker je relacija obvezna) — edini NE-kaskadni otrok
    // Order (Check/OrderItem/KotDocument/PayLink/StationTask so Cascade).
    // BREZ faze 0b prehod 1 (delete order) vrže P2003, ki se sicer samoceljivo
    // razreši v fazah 2/3, a ostane kot šum v prisma:error in SweepResult.errors.
    const locId = `${P}loc2-${RUN}`
    await db.location.create({ data: { id: locId, name: `${P}Lokacija 2`, code: `SW58B-${RUN.toUpperCase()}` } })
    const order = await db.order.create({
      data: { id: `${P}ord2-${RUN}`, orderNumber: 987655, locationId: locId, tableId: null, status: 'open', paymentStatus: 'unpaid', subtotal: 0, tax: 0, total: 0 },
    })
    const receiptId = `${RUN}-auto-${Math.random().toString(36).slice(2, 8)}`
    await db.receipt.create({
      data: {
        id: receiptId, // nid() stil — namenoma BREZ testne predpone
        receiptNumber: `R58B-${RUN}`,
        orderId: order.id,
        businessName: `${P}Podjetje`, businessAddress: `${P}Naslov`, businessId: '12345678', taxId: 'SI12345678',
        subtotal: 0, totalVat: 0, total: 0, paymentMethod: 'cash',
        locationId: locId,
      },
    })

    const res: SweepResult = await sweepTestFixtures(db, [P])

    // LUKNJA (prej): errors je vseboval 'order: Foreign key constraint violated…'
    expect(res.errors).toEqual([])
    expect(await db.receipt.count({ where: { id: receiptId } })).toBe(0)
    expect(await db.order.count({ where: { id: order.id } })).toBe(0)
    expect(res.remainingLocations).toBe(0)
  })

  // 60 s proračun (privzeto 5 s): test izvede DVA polna pregleda čez ~190 izjav.
  // Z ZDRUŽENIMI predponami (OR-seznam čez TEST_PREFIXES) je to merjeno 6,4 s na
  // hladnem Windows hostu z logom poizvedb (2026-10-19); proračun ostane velik,
  // ker je bil pretekli timeout (60 s) prav zaradi zanke PO PREDPONI — glej
  // spodnji vir-pin. V celotnem suitskem teku (748+ testov, vzporedne datoteke)
  // je 5 s premalo — Task 67 lekcija.
  test('realni podatki (brez testnih predpon) ostanejo nedotaknjeni', async () => {
    const before = await countRealLocations()
    // LEKCIJA Task 64 (CI rdeča od Task 60 neodkrita): CI tests job uporablja SVEŽO
    // prazno bazo (DATABASE_URL=file:./db/ci-fresh.db + db push BREZ seeda) — tam je
    // "realnih" lokacij 0 in invarianta je trivialno resnična. Lokalno (dev.db s
    // seedom) test teče polno: sweep NE SME dotakniti realnih vrstic.
    if (before === 0) {
      console.log('[sweep58] CI sveža baza brez realnih lokacij — invarianta trivialno resnična, polna preverba preskočena')
    } else {
      expect(before).toBeGreaterThan(0) // dev seed: "RestaurantOS Ljubljana"
    }
    const res = await sweepTestFixtures(db, TEST_PREFIXES)
    // v celotnem suitskem teku sme sweep pobrati ostanke crashanih tekov drugih
    // datotek (to je ŽELJENA samoceljivost) — zato stroge praznine ne uveljavljamo
    if (Object.keys(res.tables).length > 0) {
      console.log('[sweep58] pobrani ostanki:', JSON.stringify(res.tables))
    }
    // kritični zagotovili: lokacije počitšene, realni podatki nedotaknjeni
    expect(res.remainingLocations).toBe(0)
    const after = await countRealLocations()
    expect(after).toBe(before)
    // prava idempotenca: drugi sweep spet pusti 0 preostalih testnih lokacij
    const res2 = await sweepTestFixtures(db, TEST_PREFIXES)
    expect(res2.remainingLocations).toBe(0)
    const after2 = await countRealLocations()
    expect(after2).toBe(before)
  }, 60_000 /* dva polna sloga (pred + za) z združenimi predponami; rezerva za počasen CI host */)

  test('ključavnica: oddaljena baza (DATABASE_URL brez "file:") je zavrnjena', () => {
    const orig = process.env.DATABASE_URL
    try {
      process.env.DATABASE_URL = 'postgresql://user:pass@neon.example/db?sslmode=require'
      expect(() => assertDevDatabase()).toThrow()
      process.env.DATABASE_URL = 'mysql://user@host/db'
      expect(() => assertDevDatabase()).toThrow()
      process.env.DATABASE_URL = ''
      expect(() => assertDevDatabase()).toThrow()
    } finally {
      process.env.DATABASE_URL = orig
    }
    // veljaven dev URL ne meče
    process.env.DATABASE_URL = 'file:/home/z/my-project/db/custom.db'
    expect(() => assertDevDatabase()).not.toThrow()
    process.env.DATABASE_URL = orig
  })

  test('FIELD_SWEEP: strežniški id (nid()) + predpona v besedilu + NULL lokacija → najden in izbrisan (Task 61 sirote)', async () => {
    await seedJunk()
    // AccountsPayable POST ruta ustvari id z nid() — simuliraj pošteno siroto:
    // naključen id, testna predpona v invoiceNumber/notes, locationId NULL (SetNull po izbrisu lokacije)
    const supplier = await db.supplier.create({
      data: { id: `${P}dob-fs`, name: `${P}Dobavitelj FS`, code: `FS-${Date.now().toString(36).toUpperCase()}` },
    })
    const ap = await db.accountsPayable.create({
      data: {
        id: `nid${Date.now().toString(36)}fs`, // strežniški vzorec — BREZ testne predpone
        apNumber: 'AP-FSWEEP-SIM',
        supplierId: supplier.id,
        invoiceNumber: `${P}FStrošek`,
        notes: `${P}FStrošek`,
        dueDate: new Date(),
        subtotal: 7,
        totalAmount: 7,
        locationId: null, // SetNull sirota — id- in lokacijski prehod je ne vidita
      },
    })
    expect(await db.accountsPayable.count({ where: { id: ap.id } })).toBe(1)

    const res: SweepResult = await sweepTestFixtures(db, [P])

    expect(res.errors).toEqual([])
    // FIELD_SWEEP prehod (6. faza) najde siroto po besedilnih poljih
    expect(await db.accountsPayable.count({ where: { id: ap.id } })).toBe(0)
    expect(await db.supplier.count({ where: { id: { startsWith: P } } })).toBe(0)
  })

  test('FIELD_SWEEP enterprise: nid() id-ji + predpona v name/slug → org/brand/property izbrisani, realni nedotaknjeni (Task 62)', async () => {
    await seedJunk()
    const realSlug = `realna-${RUN}`
    const realOrg = await db.organization.create({
      data: { id: 'org-real-sweep', name: 'Realna restavracija', slug: realSlug },
    })
    // simuliraj strežniško ustvarjeno drevo: id z nid(), predpona v name (org tudi slug)
    const org = await db.organization.create({
      data: { id: `nid${RUN}e2o`, name: `${P}Holding`, slug: `${P}holding` },
    })
    const brand = await db.brand.create({
      data: { id: `nid${RUN}e2b`, organizationId: org.id, name: `${P}Znamka` },
    })
    const prop = await db.property.create({
      data: { id: `nid${RUN}e2p`, brandId: brand.id, name: `${P}Objekt` },
    })
    expect(await db.organization.count({ where: { id: org.id } })).toBe(1)

    const res: SweepResult = await sweepTestFixtures(db, [P])

    expect(res.errors).toEqual([])
    expect(await db.property.count({ where: { id: prop.id } })).toBe(0)
    expect(await db.brand.count({ where: { id: brand.id } })).toBe(0)
    expect(await db.organization.count({ where: { id: org.id } })).toBe(0)
    // realna organizacija (brez testne predpone v name/slug/id) nedotaknjena
    expect(await db.organization.count({ where: { id: realOrg.id } })).toBe(1)
    await db.organization.delete({ where: { id: realOrg.id } })
  })

  test('late FIELD_SWEEP: Employee sirota (nid() id, predpona v @unique pin, NULL lokacija) pobrana, realni PIN nedotaknjen (v1.147.0)', async () => {
    // Dokazan odpovedni način (dogodilo se je v teku suite-a): tests/issue49-51-64-payments.test.ts
    // zaposlenemu napiše DOBESEDNO predponiran `pin` (pin je @unique), id pa je nid()
    // BREZ predpone. Če tek crashne, sirota ostane; ko njena testna lokacija kasneje
    // izgine, locationId postane NULL — torej je ne vidi ne id- ne lokacijski prehod.
    // Naslednji tek pade na P2002 (`pin`) ŽE v beforeAll, bun pa preskoči CELTO
    // datoteko (19 testov), kar je videti kot "napaka izdelka", čeprav je nicenje.
    await seedJunk()
    const loc = await db.location.create({ data: { id: `${P}locL-${RUN}`, name: `${P}Lokacija L`, code: `SW58L-${RUN.toUpperCase()}` } })
    const orphan = await db.employee.create({
      data: { id: `nid${RUN}orf`, name: `${P}Sirota`, email: `nid${RUN}orf@test.local`, role: 'manager', status: 'active', sessionVersion: 0, locationId: null, pin: `${P}a` },
    })
    const real = await db.employee.create({
      data: { id: `nid${RUN}real`, name: 'Realni vodja', email: `nid${RUN}real@test.local`, role: 'manager', status: 'active', sessionVersion: 0, locationId: null, pin: '4711' },
    })
    // FK ovira (StaffShift → Employee, Restrict) z locirano predpono: dokaže, da mora
    // besedilni prehod za Employee teči ZADNJI, sicer brisanje vrže napako.
    await db.staffShift.create({
      data: { id: `nid${RUN}shift`, employeeId: orphan.id, shiftDate: new Date(), startTime: '10:00', endTime: '16:00', locationId: loc.id },
    })

    const res: SweepResult = await sweepTestFixtures(db, [P])

    expect(res.errors).toEqual([])
    expect(await db.employee.count({ where: { id: orphan.id } })).toBe(0)
    expect(await db.staffShift.count({ where: { id: `nid${RUN}shift` } })).toBe(0)
    // realni PIN (4–8 številk, brez testne predpone) sme ostati
    expect(await db.employee.count({ where: { id: real.id } })).toBe(1)
    await db.employee.delete({ where: { id: real.id } })
  })

  test('oblika počistnika: število izjav NE sme rasti s številom predpon (v1.148.0)', async () => {
    // Dokazan povratek: prejšnja oblika je zankala PO PREDPONI (`for (const p of prefixes)`).
    // TEST_PREFIXES ima 135 vnosov × ~190 faznih deleteMany × 2 pregleda na test
    // ≈ 24.000 krožnih poklicev do baze, zato je test zgoraj počil na 60 s timeoutu —
    // VIDNO rdeč, čeprav so bile poslovne tabele prazne. Predpone se morajo združiti
    // v OR-seznam (en stavek na polje/fazo), vrstni red faz pa mora ostati identičen:
    // besedilni ← id ← locationId ← id ← lokacija ← locationId ← pozni besedilni.
    const src = await Bun.file(`${import.meta.dir}/helpers/fixture-sweep.ts`).text()
    const body = src.slice(src.indexOf('export async function sweepTestFixtures'))
    // SAMO brisalni del (preštevek na koncu UPORABI isto obliko — tam je tipiziran WHERE)
    const dele = body.slice(0, body.indexOf('let remainingLocations'))
    expect(dele).not.toContain('for (const p of prefixes)')
    expect(body).toContain('const forField = ')
    // noben fazni stavek ne sme ostati posamičen (brez OR) — id in locationId prehoda sta združena
    expect(dele).not.toContain('{ locationId: { startsWith: p } }')
    expect(dele).not.toContain('{ id: { startsWith: p } }')
    // fazni vrstni red (označbe v komentarjih) — drugčen vrstni red poruši FK-odvisnosti
    const phases = ['0. FIELD_SWEEP', '1. blok prehod po id', '2. odkleni prehod po locationId',
      '3. ponovni prehod po id', '4. lokacija ZADNJA', '5. varovalka', '6. late FIELD_SWEEP']
    let prev = -1
    for (const ph of phases) {
      const at = body.indexOf(ph)
      expect(at, `faza "${ph}" mora biti v počistniku`).toBeGreaterThan(prev)
      prev = at
    }
    // preštevek preostalih lokacij je moral obstati že pred združitvijo — en pregled čez vse predpone
    expect(body).toContain('prefixes.map((p) => ({ id: { startsWith: p } }))')
  })

  test('znane testne predpone so pokrite (uhajanje nove fiksurne datoteke = vidna lokacija na prijavi)', () => {
    for (const p of ['rp1-', 'rfix-', 'rbac-p2-', '33a-', '33c-', 'uc-', 'gfb-', 'tst57-', 'stockded', 'zrepvat', 'furspost', 'storno-test-', 'torg-', 'torgl-', 'disc59-', 'integ60-', 'exp61-', 'ent62-']) {
      expect(TEST_PREFIXES).toContain(p)
    }
  })
})
