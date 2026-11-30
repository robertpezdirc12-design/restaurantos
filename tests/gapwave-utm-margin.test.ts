/**
 * GAPWAVE v1.311.0 — UTM viri + marža v X/Z (PRIMERJAVA §41–42).
 *
 * Pokriva:
 *  1. sanitizacija/kampanjski ključ (src/lib/utm.ts) — belistena polja, max dolžina,
 *     neveljaven JSON = {},
 *  2. shemska pariteta OBEH shem + prepoved tipiziranega dostopa do utmJson
 *     (P2022 zastrupitev: CI typecheck vidi schema.prisma, testi tečejo na
 *     schema.sqlite.prisma — zato samo raw SQL + graceful),
 *  3. DDL ceremonija (migrate-utm ruta + registri schema-migrations/drift-check),
 *  4. sources API — pravica reports.sales, graceful kampanje pred DDL,
 *  5. X/Z marža — buildXzReport cogs/profit/marginPct matematika + CSV/UI blok,
 *  6. i18n dinamični vir.src.* ključi (literalni scan jih ne zajame).
 */
import { describe, test, expect } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sanitizeUtm, parseUtmJson, utmCampaignKey, UTM_FIELD_MAX } from '../src/lib/utm'
import { buildXzReport } from '../src/lib/xz-report'
import { KNOWN_DRIFTS } from '../scripts/drift-check'
import { APP_VERSION } from '../src/lib/version'
import { sl } from '../src/lib/i18n/sl'
import { hr } from '../src/lib/i18n/hr'

const root = join(import.meta.dir, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf-8')

describe('gapwave — UTM sanitizacija (src/lib/utm.ts)', () => {
  test('bela lista: samo 4 polja, utm_ oblika podprta', () => {
    const out = sanitizeUtm({ utm_source: 'ig', utm_medium: 'cpc', utm_campaign: 'poletje', utm_content: 'video1', evil: 'x', admin: true })
    expect(out).toEqual({ source: 'ig', medium: 'cpc', campaign: 'poletje', content: 'video1' })
    expect(sanitizeUtm({ source: 'web', extra: 'skrit' })).toEqual({ source: 'web' })
  })

  test('max dolžina UTM_FIELD_MAX + kontrolni znaki odstranjeni', () => {
    const long = 'a'.repeat(200)
    const out = sanitizeUtm({ source: long, campaign: 'ok\nvmes' })
    expect(out.source!.length).toBe(UTM_FIELD_MAX)
    expect(out.campaign).toBe('ok vmes') // \n → ' ' (clean)
    expect(out.campaign).not.toContain('\n')
  })

  test('neobstojeci/neveljavni vhod = {} (nikoli throw)', () => {
    expect(sanitizeUtm(null)).toEqual({})
    expect(sanitizeUtm('string')).toEqual({})
    expect(sanitizeUtm([1, 2])).toEqual({})
    expect(parseUtmJson('')).toEqual({})
    expect(parseUtmJson(null)).toEqual({})
    expect(parseUtmJson('{ne json}')).toEqual({})
  })

  test('parseUtmJson kroži sanitizeUtm (shranjeni JSON je vedno belisten)', () => {
    expect(parseUtmJson('{"source":"fb","evil":"x","campaign":"c"}')).toEqual({ source: 'fb', campaign: 'c' })
  })

  test('utmCampaignKey: source/medium/campaign, manjkajoča preskočena, prazen = null', () => {
    expect(utmCampaignKey({ source: 'ig', medium: 'cpc', campaign: 'poletje' })).toBe('ig/cpc/poletje')
    expect(utmCampaignKey({ campaign: 'samo-kampanja' })).toBe('samo-kampanja')
    expect(utmCampaignKey({})).toBeNull()
  })
})

describe('gapwave — shema: utmJson samo v mirror shemi (P2022 disciplina), brez tipiziranega dostopa', () => {
  test('schema.sqlite.prisma ima Order.utmJson; schema.prisma ga namenoma NIMA do DDL (P2022)', () => {
    // P2022 disciplina (kot kds-ticket-sequence, receipt-display-policy,
    // kds-expo-fire, job-tip-points): če ima schema.prisma stolpec pred DDL,
    // Prisma vsak tipiziran Order/Table include razširi v SELECT "Order"."utmJson"
    // in žive POS rute (/api/tables, /api/orders, /api/kitchen) padejo s 500.
    expect(read('prisma/schema.sqlite.prisma')).toMatch(/utmJson\s+String\s+@default\("\{\}"\)/)
    expect(read('prisma/schema.prisma')).not.toMatch(/utmJson\s+String\s+@default\("\{\}"\)/)
  })

  test('nikjer tipiziran dostop (create/select/where z utmJson:) — samo raw SQL', () => {
    // P2022 zastrupitev: CI typecheck-prod generira iz schema.prisma (stolpec VIDI),
    // testi pa runajo na schema.sqlite.prisma — tipiziran dostop bi na starejši bizi
    // podrl ustvarjanje naročil. Zato je vse r/w prek raw SQL v try/catch.
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === '.next') continue
        const p = join(dir, name)
        const st = statSync(p)
        if (st.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(name)) {
          const src = readFileSync(p, 'utf-8')
          if (/utmJson\s*:/.test(src)) offenders.push(p)
        }
      }
    }
    walk(join(root, 'src'))
    expect(offenders).toEqual([])
  })

  test('web-portal: sanitizacija + post-create raw UPDATE v try/catch (ne create z utmJson)', () => {
    const src = read('src/app/api/public/web-portal/route.ts')
    expect(src).toContain('sanitizeUtm')
    expect(src).toContain('$executeRaw')
    expect(src).toContain('utmJson')
    expect(src).toContain('try')
    expect(src).toContain('catch')
    // create klic NE sme imeti utmJson polja (preverjeno zgoraj tudi splošno)
    expect(/create\(\{[^}]*utmJson/s.test(src)).toBe(false)
  })

  test('gostovska stran /s/[token] zajame URL UTM in ga pošlje s POST', () => {
    const src = read('src/app/s/[token]/page.tsx')
    expect(src).toContain('window.location.search')
    expect(src).toContain('sanitizeUtm')
    expect(src).toContain('utm')
    // D (revizija DDL klika): prvi stik preživi reload brez ?utm_* —
    // sessionStorage per token + obnova skozi isto sanitize pot (parseUtmJson);
    // shranjeno zmaga (doktrina prvi stik, POROCILA §4).
    expect(src).toContain('sessionStorage')
    expect(src).toContain('ro_web_utm_')
    expect(src).toContain('parseUtmJson')
  })
})

describe('gapwave — DDL ceremonija (Issue#3 vzorec)', () => {
  test('POST /api/admin/migrate-utm: idempotenten ADD + centralna vloga + audit', () => {
    const src = read('src/app/api/admin/migrate-utm/route.ts')
    expect(src).toContain('ADD COLUMN IF NOT EXISTS')
    expect(src).toContain('utmJson')
    expect(src).toContain('requireCentralRole')
    expect(src).toContain('SCHEMA_MIGRATION_GAPWAVE_UTM')
    expect(src).toContain("id: 'gapwave_utm'")
    // Issue#3 vzorec (kot migrate-job-tip-points): pre-probe alreadyApplied
    // (BREZ drugega audita pri ponovnem klicu) + tableExists 409 guard.
    expect(src).toContain('utmColumnPresent')
    expect(src).toContain('alreadyApplied: true')
    expect(src).toContain('Tabela Order ne obstaja')
    expect(src).toContain('orderTableExists')
  })

  test('schema-migrations: vnos gapwave-utm s columnExists sondom', () => {
    const src = read('src/lib/schema-migrations.ts')
    expect(src).toContain("id: 'gapwave-utm'")
    expect(src).toContain("columnExists('Order', 'utmJson')")
    expect(src).toContain('mig.gapwaveUtm.desc')
  })

  test('drift-check: isUtmStatement + KNOWN_DRIFTS vnos (dvosmeren CI pred/po DDL)', () => {
    const src = read('scripts/drift-check.ts')
    expect(src).toContain('isUtmStatement')
    expect(src).toContain('gapwave-utm')
    expect(src).toContain('utmJson')
    const gw = KNOWN_DRIFTS.find((k) => k.id === 'gapwave-utm')
    expect(gw).toBeDefined()
    expect(gw!.reason).toContain('/api/admin/migrate-utm')
    expect(gw!.reason).toContain('P2022 disciplina')
    expect(gw!.reason).toContain('DROP COLUMN')
  })

  test('classifyDrift: ADD in DROP sta KNOWN, drug stolpec ne', async () => {
    // Regresija: \b za zaključnim navedkom ne ujeme — CI je to enkrat že padel.
    const { classifyDrift, isUtmStatement } = await import('../scripts/drift-check')
    const addStmt = `ALTER TABLE "Order" ADD COLUMN "utmJson" TEXT NOT NULL DEFAULT '{}'`
    const dropStmt = `ALTER TABLE "Order" DROP COLUMN "utmJson"`
    expect(isUtmStatement(addStmt)).toBe(true)
    expect(isUtmStatement(dropStmt)).toBe(true)
    const clsAdd = classifyDrift(addStmt)
    expect(clsAdd.unexpected).toEqual([])
    expect(clsAdd.known.map((k) => k.id)).toContain('gapwave-utm')
    const clsDrop = classifyDrift(dropStmt)
    expect(clsDrop.unexpected).toEqual([])
    expect(clsDrop.known.map((k) => k.id)).toContain('gapwave-utm')
    // multi-clause z drugim stolpcem NI znan (stroga allowlist)
    expect(isUtmStatement(`ALTER TABLE "Order" ADD COLUMN "other" TEXT, ADD COLUMN "utmJson" TEXT`)).toBe(false)
    expect(isUtmStatement(`ALTER TABLE "Order" DROP COLUMN "other"`)).toBe(false)
  })

  test('DDL-SEZNAM dokumentira A.5 gapwave-utm (tiho pending, P2022 disciplina)', () => {
    const src = read('docs/DDL-SEZNAM-PRODUKCIJA.md')
    expect(src).toContain('gapwave-utm')
    expect(src).toContain('P2022')
    expect(src).toContain('migrate-utm')
  })
})

describe('gapwave — sources API (viri + kampanje)', () => {
  test('pravica reports.sales + locationScope + graceful kampanje', () => {
    const src = read('src/app/api/reports/sources/route.ts')
    expect(src).toContain("requirePermission(req, 'reports.sales')")
    expect(src).toContain('locationScope')
    expect(src).toContain('campaignsAvailable')
    expect(src).toContain('byCampaign')
    expect(src).toContain('Prisma.sql') // dialect-neutral raw (PG + SQLite)
    expect(src).toContain('groupBy')
  })

  test('SourcesCard: data-region + days7/30/90 + DDL hint; render pod reports.sales', () => {
    const card = read('src/components/tabs/analitika-tab.tsx')
    expect(card).toContain('sources-card')
    expect(card).toContain('vir.campaignsOff')
    // A (DDL A.5 / POROCILA §4): CSV izvoz kartice — vzorec tempo/menu-engineering,
    // gumb z literalom CSV (brez novih i18n ključev), ime datoteke ASCII.
    expect(card).toContain('downloadCSV(`viri-kampanje_')
    expect(card).toContain('data-region="sources-csv"')
    // E (revizija DDL klika): DDL namig tudi ob praznem obdobju (prej skrit
    // znotraj orders>0) + content podnaslov pod ključem kampanje (0 novih i18n).
    expect(card).toContain('data.totals.orders === 0 && !busy && !data.campaignsAvailable')
    expect(card).toContain('block text-[11px]')
    const dash = read('src/app/dashboard/page.tsx')
    expect(dash).toContain('hasPerm(\'reports.sales\') && <SourcesCard />')
    const tabs = read('src/components/dashboard-tabs.tsx')
    expect(tabs).toContain('SourcesCard')
  })
})

describe('gapwave — X/Z marža (recipe_basis_current)', () => {
  const base = {
    from: '2026-11-01',
    to: '2026-11-30',
    grossSales: 1200,
    netSales: 1000,
    vatByRate: [{ rate: 22, base: 1000, amount: 220 }],
    paymentsByMethod: [{ method: 'cash', amount: 1000 }],
    discountsTotal: 0,
    tipsTotal: 0,
    voidedCount: 0,
    voidedTotal: 0,
    wasteTotal: 0,
    covers: 50,
    avgPartySize: 2,
    prevNetSales: 800,
    prevCovers: 40,
    prevFrom: '2026-10-01',
    prevTo: '2026-10-31',
  }

  test('cogs → profit in marginPct (1 decimal)', () => {
    const r = buildXzReport({ ...base, cogs: 300 })
    expect(r.cogs).toBe(300)
    expect(r.profit).toBe(700)
    expect(r.marginPct).toBe(70)
  })

  test('brez cogs vnosa = cogs 0, profit = neto (stari klici ostanejo veljavni)', () => {
    const r = buildXzReport(base)
    expect(r.cogs).toBe(0)
    expect(r.profit).toBe(1000)
    expect(r.marginPct).toBe(100)
  })

  test('netSales 0 → marginPct null (brez lažnega ∞); negativni cogs se omeji na 0', () => {
    const r = buildXzReport({ ...base, netSales: 0, grossSales: 0, cogs: 50 })
    expect(r.marginPct).toBeNull()
    expect(r.profit).toBe(-50) // aritmetika: 0 − 50 (v praksi nemogoče — cogs iz plačanih receiptov)
    const r2 = buildXzReport({ ...base, cogs: -100 })
    expect(r2.cogs).toBe(0)
    expect(r2.profit).toBe(1000)
  })

  test('export route: COGS blok po receptih + CSV DOBIČKOVNOST + UI xz-margin-block', () => {
    const exp = read('src/app/api/reports/export/route.ts')
    expect(exp).toContain('recipeCostFromRows')
    expect(exp).toContain('DOBIČKOVNOST (PRIMERJAVA §42)')
    expect(exp).toContain('cogs,')
    expect(exp).toContain('voided: false') // ne-void postavke
    const back = read('src/components/tabs/backoffice-tab.tsx')
    expect(back).toContain('xz-margin-block')
    expect(back).toContain('acct.xzCogsBasis')
    const xz = read('src/lib/xz-report.ts')
    expect(xz).toContain('recipe_basis_current')
  })
})

describe('gapwave — i18n (sl+hr pariteta; dinamični ključi)', () => {
  const keys = [
    'vir.title', 'vir.desc', 'vir.orders', 'vir.revenue', 'vir.srcTitle', 'vir.colSource',
    'vir.typeTitle', 'vir.colType', 'vir.campaignsTitle', 'vir.campaignsOff',
    'vir.noCampaigns', 'vir.empty', 'vir.campaign',
    'vir.src.pos', 'vir.src.qr', 'vir.src.kiosk', 'vir.src.web', 'vir.src.delivery',
    'acct.xzMarginTitle', 'acct.xzCogs', 'acct.xzProfit', 'acct.xzMargin', 'acct.xzCogsBasis',
    'mig.gapwaveUtm.desc',
  ]

  test('vseh 24 novih ključev obstaja v sl IN hr (dinamični vir.src.* test ne zajame)', () => {
    const sll = sl as Record<string, string>
    const hrr = hr as Record<string, string>
    const missing = keys.filter((k) => sll[k] === undefined || hrr[k] === undefined)
    expect(missing).toEqual([])
    expect(keys.length).toBe(24)
  })

  test('pariteta: sl in hr imata enako število ključev (4384 po val)', () => {
    expect(Object.keys(sl).length).toBe(4384)
    expect(Object.keys(hr).length).toBe(4384)
    expect(Object.keys(sl).length).toBe(Object.keys(hr).length)
  })
})

describe('gapwave — val v1.311.0', () => {
  test('APP_VERSION in compose pin', () => {
    expect(APP_VERSION).toBe('1.314.11')
    expect(read('deploy/docker-compose.yml')).toContain('restaurantos:1.314.11')
  })

  test('POROCILA-PRAVILA.md obstaja in dokumentira COGS basis + kaj NI prihodek', () => {
    const doc = read('docs/POROCILA-PRAVILA.md')
    expect(doc).toContain('recipe_basis_current')
    expect(doc).toContain('Odpri/odprti računi')
    expect(doc).toContain('Stornirani računi')
    expect(doc).toContain('Napitnine')
    expect(doc).toContain('Order.utmJson')
    // C (doc-truth): ključ je spoj source/medium/campaign (NE »prva sestavina«,
    // NE charset whitelist / ≤128 — stari zapis je bil napačen).
    expect(doc).toContain('source/medium/campaign')
    expect(doc).not.toContain('prva** sestavina')
    expect(doc).toContain('≤64 znakov na polje')
  })
})
