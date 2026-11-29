/**
 * v1.311.1 — DASHBOARD LUKNJE (verifikacija trditev »Mesečni prodajni
 * dashboard« → lastnik izbral izpolnitev vseh3):
 *   1. dnevni graf prometa (trditev je bila ❌ — samo urni + toplotna matrika),
 *   2. poročilo izdanih popusti po zaposlenem/razlogu/vrsti + primerjava (❌),
 *   3. location filter ni bil ožičen v poročilne kartice (⚠️).
 *
 * Pin prepreči regresijo: če kdo od treh stolpov pade (graf izgine, ruta
 * izgine, kartica neha pošiljati locationId, kontekst pade), test pade pred CI-jem.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sl } from '../src/lib/i18n/sl'
import { hr } from '../src/lib/i18n/hr'
import { APP_VERSION } from '../src/lib/version'

const root = join(import.meta.dir, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf-8')

describe('v1.311.1 — val (verzioniran: +13 i18n ključev)', () => {
  test('APP_VERSION in compose pin', () => {
    expect(APP_VERSION).toBe('1.311.1')
    expect(read('src/lib/version.ts')).toContain("APP_VERSION = '1.311.1'")
    expect(read('deploy/docker-compose.yml')).toContain('restaurantos:1.311.1')
  })

  test('i18n: vseh13 novih ključev v sl IN hr + števec 4384', () => {
    const keys = [
      'sbh.dailyTitle',
      'discu.title', 'discu.desc', 'discu.byStaff', 'discu.byRule', 'discu.byType',
      'discu.thRule', 'discu.thType', 'discu.thAmount', 'discu.thUses',
      'discu.noReason', 'discu.prev', 'discu.empty',
    ]
    for (const k of keys) {
      expect(Object.keys(sl)).toContain(k)
      expect(Object.keys(hr)).toContain(k)
    }
    expect(Object.keys(sl).length).toBe(4384)
    expect(Object.keys(hr).length).toBe(4384)
  })

  test('worklog vrh nosi Task ID tega vala', () => {
    const wl = read('worklog.md')
    expect(wl.slice(0, 15000)).toContain('Task ID: v1.311.1-dashboard-dnevni-graf-popusti-lokacije-x')
  })
})

describe('v1.311.1 — dnevni graf prometa', () => {
  test('SalesByHourCard: dailyData iz days + BarChart + sbh.dailyTitle', () => {
    const src = read('src/components/tabs/ops-cards.tsx')
    expect(src).toContain('const dailyData = (data?.days || []).map((d) => (')
    expect(src).toContain('d.dayBuckets.reduce((a, b) => a + b.revenue, 0)')
    expect(src).toContain('dataKey="dan"')
    expect(src).toContain('dataKey="promet"')
    expect(src).toContain("t('sbh.dailyTitle')")
    // dnevni graf je DODATK k urnemu — urni ostane nedotaknjen
    expect(src).toContain('dataKey="ura"')
  })
})

describe('v1.311.1 — poročilo izdanih popusti', () => {
  test('ruta: audit DISCOUNT_APPLIED + §2 paid osnova + prevWindow + locationId', () => {
    const src = read('src/app/api/reports/discounts/route.ts')
    expect(src).toContain("action: 'DISCOUNT_APPLIED'")
    expect(src).toContain("paymentStatus: { in: ['paid', 'partial'] }")
    expect(src).toContain('prevWindow')
    expect(src).toContain('locationParamScope')
    expect(src).toContain("requirePermission(req, 'reports.sales')")
    expect(src).toContain('__noreason__')
    // dimenzije trditve: po zaposlenem (by), razlogu (name/reasonText), vrsti (source)
    expect(src).toContain('bump(byStaff')
    expect(src).toContain('bump(byRule')
    expect(src).toContain('bump(byType')
    // caveat dokumentiran (zamenjava popusta šteje2× — signal, ne tiha napaka)
    expect(src).toContain('DISCOUNT_REMOVED')
  })

  test('DiscountUsageCard: data-region +3 pivota + CSV + gating na dashboardu', () => {
    const card = read('src/components/tabs/analitika-tab.tsx')
    expect(card).toContain('data-region="discounts-usage-card"')
    expect(card).toContain('data-region="discounts-csv"')
    expect(card).toContain("downloadCSV(`popusti_")
    expect(card).toContain('discu.byStaff')
    expect(card).toContain('discu.byRule')
    expect(card).toContain('discu.byType')
    expect(card).toContain('acct.xzCompare')
    expect(card).toContain('DiscuPivot')
    const dash = read('src/app/dashboard/page.tsx')
    expect(dash).toContain("hasPerm('reports.sales') && <DiscountUsageCard />")
    const tabs = read('src/components/dashboard-tabs.tsx')
    expect(tabs).toContain('DiscountUsageCard')
  })
})

describe('v1.311.1 — location filter poročilnih kartic', () => {
  test('kontekst: LocationFilterContext + provider na dashboardu', () => {
    const ctx = read('src/components/location-filter.tsx')
    expect(ctx).toContain('LocationFilterContext')
    expect(ctx).toContain('useLocationFilter')
    const dash = read('src/app/dashboard/page.tsx')
    expect(dash).toContain('<LocationFilterContext.Provider value={viewLoc}>')
    expect(dash).toContain('import { LocationFilterContext } from')
  })

  test('server: locationParamScope (fail-closed) v lib/api +5 rut ga uporablja', () => {
    const api = read('src/lib/api.ts')
    expect(api).toContain('export function locationParamScope')
    expect(api).toContain('{ locationId: { in: [] } }') // tuja lokacija = prazen rezultat
    const routes = [
      'src/app/api/reports/sales-by-hour/route.ts',
      'src/app/api/reports/staff-performance/route.ts',
      'src/app/api/reports/labor-cost/route.ts',
      'src/app/api/reports/sources/route.ts',
      'src/app/api/menu-engineering/route.ts',
    ]
    for (const r of routes) {
      const src = read(r)
      expect(src).toContain('locationParamScope(')
      expect(src).toContain("searchParams.get('locationId')")
    }
  })

  test('kartic: useLocationFilter + locationId v query (6 kartic)', () => {
    const files = ['src/components/tabs/ops-cards.tsx', 'src/components/tabs/analitika-tab.tsx']
    let wired = 0
    for (const f of files) {
      const src = read(f)
      expect(src).toContain("import { useLocationFilter } from '@/components/location-filter'")
      wired += (src.match(/loc \? `&locationId=\$\{encodeURIComponent\(loc\)\}` : ''/g) || []).length
    }
    // sbh, labor-cost, menu-eng (tab), pour-cost, staff, sources (+ discu)
    expect(wired).toBeGreaterThanOrEqual(6)
  })

  test('brez pobega: scope vedno zmaga nad query (komentar + koda)', () => {
    const api = read('src/lib/api.ts')
    const idx = api.indexOf('export function locationParamScope')
    const body = api.slice(idx, idx + 900)
    expect(body).toContain('if (!qLoc) return scope')
    expect(body).toContain('list.includes(qLoc)')
  })
})
