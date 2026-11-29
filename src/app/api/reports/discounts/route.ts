import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail, locationScope, locationParamScope } from '@/lib/api'
import { num, r2 } from '@/lib/map'

/**
 * v1.311.1 (revizija dashboard luknj — P1 »Popusti po zaposlenem, razlogu in
 * vrsti + primerjava s prejšnjim obdobjem«).
 *
 * VIR PODATKOV: audit `DISCOUNT_APPLIED` (Issue #19 trail) — edino mesto, kjer
 * hkrati živijo znesek, pravilo (name), vir (register|adhoc|coupon), razlog
 * (reasonText) in kdo je popust dal (`by`). Order NIMA shranjenega discountId
 * (samo znesek `Order.discount`), OrderItem.discountAmount je mirovni legacy —
 * zato poročila NI mogoče zgraditi iz Order tabel brez izgube dimenzij.
 *
 * OSNOVA (POROCILA §2): popust šteje, če je bil njegov račun PORAVNAN
 * (paymentStatus ∈ {paid, partial}) — odprta/ preklicana naročila ne štejejo.
 * Filtriranje: audit timestamp v oknu ∧ plačan račun (entityId → Order).
 *
 * LOKACIJA: `?locationId` (dashboard glava) prekriva scope prek
 * locationParamScope — tuja lokacija = prazen rezultat, NIKOLI pobeg.
 *
 * CAVEAT (dokumentiran): zamenjava popusta (DISCOUNT_REMOVED + nov
 * DISCOUNT_APPLIED) šteje kot dve uporabi — redka pot, neto čiščenje ni v
 * tem valu (signal, ne tiha napaka).
 *
 * OBDOBJE: default 1. v mesecu → danes (kot sources); primerjava = enako
 * dolgo okno takoj pred oknom (kot X/Z §zz prevWindow).
 */

interface Appl {
  amount: number
  name: string | null
  source: string
  by: string | null
  reasonText: string | null
}

function prevWindow(from: Date, to: Date): { from: Date; to: Date } {
  const span = to.getTime() - from.getTime()
  const pTo = new Date(from.getTime() - 1)
  const pFrom = new Date(pTo.getTime() - span)
  return { from: pFrom, to: pTo }
}

function parseApplied(details: string): Appl | null {
  try {
    const j = JSON.parse(details) as Record<string, unknown>
    const amount = num(j.amount)
    if (!(amount > 0)) return null
    return {
      amount,
      name: typeof j.name === 'string' && j.name ? j.name : null,
      source: typeof j.source === 'string' && j.source ? j.source : 'register',
      by: typeof j.by === 'string' && j.by ? j.by : null,
      reasonText: typeof j.reasonText === 'string' && j.reasonText ? j.reasonText : null,
    }
  } catch {
    return null
  }
}

type Pivot = Map<string, { amount: number; uses: number }>

function bump(map: Pivot, key: string, amount: number) {
  const cur = map.get(key) || { amount: 0, uses: 0 }
  cur.amount = r2(cur.amount + amount)
  cur.uses += 1
  map.set(key, cur)
}

function pivotRows(map: Pivot) {
  return [...map.entries()]
    .map(([key, v]) => ({ key, amount: v.amount, uses: v.uses }))
    .sort((a, b) => b.amount - a.amount)
}

/** Vsa DISCOUNT_APPLIED v oknu → filtrirano na plačane račune → agregati. */
async function aggregate(from: Date, to: Date, scope: { locationId?: string | { in: string[] } }) {
  const audits = await db.auditLog.findMany({
    where: { action: 'DISCOUNT_APPLIED', timestamp: { gte: from, lte: to }, ...scope },
    select: { entityId: true, details: true },
    take: 20000,
  })
  const orderIds = [...new Set(audits.map((a) => a.entityId).filter((v): v is string => !!v))]
  const paid = new Set<string>()
  if (orderIds.length > 0) {
    const orders = await db.order.findMany({
      where: { id: { in: orderIds }, paymentStatus: { in: ['paid', 'partial'] } },
      select: { id: true },
      take: 20000,
    })
    for (const o of orders) paid.add(o.id)
  }

  const byStaff: Pivot = new Map()
  const byRule: Pivot = new Map()
  const byType: Pivot = new Map()
  let amount = 0
  let uses = 0
  for (const a of audits) {
    if (!a.entityId || !paid.has(a.entityId)) continue
    const appl = parseApplied(a.details)
    if (!appl) continue
    amount = r2(amount + appl.amount)
    uses += 1
    bump(byStaff, appl.by || '—', appl.amount)
    bump(byRule, appl.name || appl.reasonText || '__noreason__', appl.amount)
    bump(byType, appl.source, appl.amount)
  }
  return { amount, uses, byStaff: pivotRows(byStaff), byRule: pivotRows(byRule), byType: pivotRows(byType) }
}

export async function GET(req: NextRequest) {
  const user = await requirePermission(req, 'reports.sales')
  if (isResponse(user)) return user

  const url = new URL(req.url)
  const now = new Date()
  const fromP = url.searchParams.get('from')
  const toP = url.searchParams.get('to')
  const from = fromP ? new Date(`${fromP}T00:00:00`) : (() => { const d = new Date(now); d.setDate(1); d.setHours(0, 0, 0, 0); return d })()
  const to = toP ? new Date(`${toP}T23:59:59.999`) : now
  if (isNaN(from.getTime()) || isNaN(to.getTime())) return fail('Neveljaven datum (pričakovano YYYY-MM-DD).', 400)
  if (from > to) return fail('Datum "from" je za datumom "to".', 400)

  const scope = locationParamScope(await locationScope(user), url.searchParams.get('locationId'))
  const pw = prevWindow(from, to)
  const [cur, prev] = await Promise.all([
    aggregate(from, to, scope),
    aggregate(pw.from, pw.to, scope),
  ])

  return ok({
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
    prevFrom: pw.from.toISOString().slice(0, 10),
    prevTo: pw.to.toISOString().slice(0, 10),
    generatedAt: now.toISOString(),
    totals: { amount: cur.amount, uses: cur.uses },
    prev: { amount: prev.amount, uses: prev.uses },
    byStaff: cur.byStaff,
    byRule: cur.byRule,
    byType: cur.byType,
  })
}
