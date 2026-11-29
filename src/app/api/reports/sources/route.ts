import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requirePermission, isResponse, ok, fail, locationScope, locationParamScope } from '@/lib/api'
import { num } from '@/lib/map'
import { parseUtmJson, utmCampaignKey, type UtmAttribution } from '@/lib/utm'

/**
 * GAPWAVE v1.311.0 (PRIMERJAVA — »By source: dine-in, takeaway, website,
 * aggregator — with campaign UTM tags«).
 *
 * GET /api/reports/sources?from=YYYY-MM-DD&to=YYYY-MM-DD
 *  - byType     — tip naročila (dine-in/takeaway/delivery) iz Order.type
 *  - bySource   — izvor kanala iz Order.orderSource (pos | qr | kiosk | web | delivery)
 *  - byCampaign — UTM kampanje iz Order.utmJson (PRVI STIK oglasa)
 *
 * DISCIPLINA PODATKOV:
 *  - obseg = PLAČANA naročila (paidAt v oknu, paymentStatus paid|partial) —
 *    ista osnova kot food-cost (salesBasis: paid_at); odprta/neporavnana se ne
 *    štejejo (glej docs/POROCILA-PRAVILA.md);
 *  - lokacijski scope = locationScope (centralne vloge = org, ostali = svoja lokacija);
 *  - utmJson je DDL stolpec (admin ruta /api/admin/migrate-utm): PRED klikom
 *    raw poizvedba pade na unknown-column → byCampaign: [] + campaignsAvailable:false
 *    (graceful — poročilo viri deluje naprej iz orderSource/type).
 */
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

  // v1.311.1: ?locationId UI filter (dashboard glava) prekriva scope — fail-closed
  const locScope = locationParamScope(await locationScope(user), url.searchParams.get('locationId'))
  // Tipizirana WhereInput: CI typecheck-prod generira iz schema.prisma (PG) kjer
  // je PaymentStatus ENUM — brez kontekstne tipizacije bi bil { in: string[] } in
  // tsc bi zavrnil (lokalni SQLite klient tega ne vidi — dvojna shema).
  const baseWhere: Prisma.OrderWhereInput = {
    paidAt: { gte: from, lte: to },
    paymentStatus: { in: ['paid', 'partial'] },
    ...locScope,
  }

  const [bySourceRaw, byTypeRaw, totals] = await Promise.all([
    db.order.groupBy({
      by: ['orderSource'],
      where: baseWhere,
      _count: { _all: true },
      _sum: { total: true },
    }),
    db.order.groupBy({
      by: ['type'],
      where: baseWhere,
      _count: { _all: true },
      _sum: { total: true },
    }),
    db.order.aggregate({
      where: baseWhere,
      _count: { _all: true },
      _sum: { total: true },
    }),
  ])

  // ── UTM kampanje (raw SQL — stolpec je DDL; glej glavo rute) ──────────────
  // Prisma.sql fragmenti: placeholderji se prevedejo pravilno za PG (prod) in
  // SQLite (testi); dinamični lokacijski scope kot ločen fragment.
  let locFragment = Prisma.empty
  if ('locationId' in locScope && locScope.locationId !== undefined) {
    if (typeof locScope.locationId === 'string') {
      locFragment = Prisma.sql`AND "locationId" = ${locScope.locationId}`
    } else if (Array.isArray(locScope.locationId.in)) {
      locFragment = locScope.locationId.in.length === 0
        ? Prisma.sql`AND 1 = 0`
        : Prisma.sql`AND "locationId" IN (${Prisma.join(locScope.locationId.in)})`
    }
  }

  let byCampaign: {
    key: string
    source: string
    medium: string
    campaign: string
    content: string
    orders: number
    total: number
  }[] = []
  let campaignsAvailable = true
  try {
    const rows = await db.$queryRaw<{ utm: string; orders: bigint | number; total: unknown }[]>`
      SELECT "utmJson" AS utm, COUNT(*) AS orders, COALESCE(SUM("total"), 0) AS total
      FROM "Order"
      WHERE "paidAt" >= ${from} AND "paidAt" <= ${to}
        AND "paymentStatus" IN ('paid', 'partial')
        ${locFragment}
      GROUP BY "utmJson"`
    const seen = new Map<string, { source: string; medium: string; campaign: string; content: string; orders: number; total: number }>()
    for (const r of rows) {
      const utm: UtmAttribution = parseUtmJson(String(r.utm ?? ''))
      const key = utmCampaignKey(utm)
      if (!key) continue // prazen object / brez polj — ni kampanja, ne štejemo
      const agg = seen.get(key) || { source: utm.source || '', medium: utm.medium || '', campaign: utm.campaign || '', content: utm.content || '', orders: 0, total: 0 }
      agg.orders += Number(r.orders ?? 0)
      agg.total += num(String(r.total ?? 0))
      seen.set(key, agg)
    }
    byCampaign = [...seen.entries()]
      .map(([key, v]) => ({ key, ...v, total: Math.round(v.total * 100) / 100 }))
      .sort((a, b) => b.total - a.total || b.orders - a.orders)
      .slice(0, 50)
  } catch {
    // DDL Order.utmJson še ni apliciran (admin/migrate-utm) — graceful prazno
    campaignsAvailable = false
    byCampaign = []
  }

  return ok({
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
    generatedAt: new Date().toISOString(),
    totals: { orders: totals._count?._all ?? 0, total: Math.round(num(String(totals._sum.total ?? 0)) * 100) / 100 },
    bySource: bySourceRaw
      .map((r) => ({ source: r.orderSource, orders: r._count._all, total: Math.round(num(String(r._sum.total ?? 0)) * 100) / 100 }))
      .sort((a, b) => b.total - a.total),
    byType: byTypeRaw
      .map((r) => ({ type: r.type, orders: r._count._all, total: Math.round(num(String(r._sum.total ?? 0)) * 100) / 100 }))
      .sort((a, b) => b.total - a.total),
    byCampaign,
    campaignsAvailable,
  })
}
