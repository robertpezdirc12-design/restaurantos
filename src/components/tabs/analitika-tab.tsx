'use client'

import { useEffect, useState } from 'react'
import { api, fmtEUR, fmtFixedSI, downloadCSV, getToken } from '@/lib/client'
import { useI18n } from '@/components/i18n'
import { useLocationFilter } from '@/components/location-filter'
import { toast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import {
  ResponsiveContainer, ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip as RTooltip, ReferenceLine, Legend,
} from 'recharts'
import { Loader2, RefreshCw, TrendingUp, CheckCircle2, Timer, Database, ChevronDown, Scale, Download, AlertTriangle, Users, Hourglass, Gauge, Percent } from 'lucide-react'

/* ─────────────── OPS-8 v1.71.0 — MENU ENGINEERING (Kasavana-Smith) ─────────────── */

type MeQuadrant = 'stars' | 'plowhorses' | 'puzzles' | 'dogs' | 'unknown'

interface MeItemRow {
  id: string; name: string; category: string; price: number; qtySold: number
  revenue: number; cost: number; costKnown: boolean
  cm: number; foodCostPct: number; popShare: number; quadrant: MeQuadrant
}
interface MeResp {
  days: number; generatedAt: string
  categories: { name: string; qtyThreshold: number; cmThreshold: number }[]
  items: MeItemRow[]
}

const ME_QUADRANT_STYLE: Record<MeQuadrant, { badge: string; dot: string }> = {
  stars: { badge: 'bg-emerald-100 text-emerald-800 border-emerald-200', dot: '#059669' },
  plowhorses: { badge: 'bg-amber-100 text-amber-800 border-amber-200', dot: '#d97706' },
  puzzles: { badge: 'bg-violet-100 text-violet-800 border-violet-200', dot: '#7c3aed' },
  dogs: { badge: 'bg-rose-100 text-rose-800 border-rose-200', dot: '#e11d48' },
  unknown: { badge: 'bg-stone-100 text-stone-600 border-stone-200', dot: '#a8a29e' },
}

interface MePoint { x: number; y: number; name: string; category: string; qtySold: number; revenue: number; cost: number; price: number; quadrant: MeQuadrant }

function MeScatterTooltip({ active, payload, tx }: { active?: boolean; payload?: { payload?: MePoint }[]; tx: (key: string) => string }) {
  if (!active || !payload?.length || !payload[0]?.payload) return null
  const p = payload[0].payload
  return (
    <div className="rounded-lg border border-stone-200 bg-white p-2.5 text-xs shadow-lg max-w-64" role="status">
      <p className="font-semibold truncate">{p.name}</p>
      <p className="text-stone-500">{p.category}</p>
      <p className="mt-1">{tx('me.q.' + p.quadrant)}</p>
      <p className="mt-1">{tx('me.th.pop')}: {fmtFixedSI(p.x, 1)} %</p>
      <p>{tx('me.th.cm')}: {fmtEUR(p.y)}</p>
      <p>{tx('me.th.revenue')}: {fmtEUR(p.revenue)} · {tx('me.th.sold')}: {p.qtySold}</p>
      <p className="text-stone-500">{tx('me.th.cost')}: {fmtEUR(p.cost)} / {fmtEUR(p.price)}</p>
    </div>
  )
}

export function MenuEngineeringTab() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const [days, setDays] = useState<'30' | '60' | '90'>('30')
  const [cat, setCat] = useState('ALL')
  const [data, setData] = useState<MeResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const d = await api<MeResp>(`/api/menu-engineering?days=${days}${loc ? `&locationId=${encodeURIComponent(loc)}` : ''}`)
        if (alive) { setData(d); setCat('ALL') }
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [days, reload, loc])

  const items = data?.items ?? []
  const filtered = cat === 'ALL' ? items : items.filter((i) => i.category === cat)
  const catsShown = (data?.categories ?? []).filter((c) => cat === 'ALL' || c.name === cat)
  const meanQtyThr = catsShown.length ? catsShown.reduce((s, c) => s + c.qtyThreshold, 0) / catsShown.length : 0
  const meanCmThr = catsShown.length ? catsShown.reduce((s, c) => s + c.cmThreshold, 0) / catsShown.length : 0
  const known = filtered.filter((i) => i.costKnown)
  const points: MePoint[] = known.map((i) => ({
    x: i.popShare, y: i.cm, name: i.name, category: i.category,
    qtySold: i.qtySold, revenue: i.revenue, cost: i.cost, price: i.price, quadrant: i.quadrant,
  }))
  const unknownCount = filtered.filter((i) => !i.costKnown).length

  const exportCsv = () => {
    const rows: (string | number | null)[][] = [
      [t('me.th.item'), t('me.th.category'), t('me.th.sold'), t('me.th.revenue'), t('me.th.cost'), t('me.th.cm'), t('me.th.fc'), t('me.th.pop'), t('me.th.quadrant'), t('me.th.action')],
      ...filtered.map((i) => [
        i.name, i.category, i.qtySold, i.revenue.toFixed(2),
        i.costKnown ? i.cost.toFixed(2) : '—', i.costKnown ? i.cm.toFixed(2) : '—',
        i.costKnown ? i.foodCostPct.toFixed(1) : '—', i.popShare.toFixed(1),
        t('me.q.' + i.quadrant), t('me.act.' + i.quadrant),
      ]),
    ]
    downloadCSV(`menu-inzeniring-${days}dni.csv`, rows)
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-1.5"><TrendingUp className="w-4 h-4" /> {t('me.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-stone-500">{t('me.desc')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5 w-40">
              <Label htmlFor="me-period">{t('me.period')}</Label>
              <Select value={days} onValueChange={(v) => setDays(v as '30' | '60' | '90')}>
                <SelectTrigger id="me-period"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="30">{t('me.days30')}</SelectItem>
                  <SelectItem value="60">{t('me.days60')}</SelectItem>
                  <SelectItem value="90">{t('me.days90')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 w-48">
              <Label htmlFor="me-cat">{t('me.category')}</Label>
              <Select value={cat} onValueChange={setCat}>
                <SelectTrigger id="me-cat"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">{t('me.allCat')}</SelectItem>
                  {(data?.categories ?? []).map((c) => <SelectItem key={c.name} value={c.name}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1" />
            {filtered.length > 0 && (
              <Button size="sm" variant="outline" onClick={exportCsv} className="gap-1.5">
                <Database className="w-3.5 h-3.5" /> {t('me.exportCsv')}
              </Button>
            )}
          </div>

          {err && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3">
              <p className="text-sm text-red-700">{t('me.error')} <span className="text-red-500/80">{err}</span></p>
              <Button size="sm" variant="outline" onClick={() => setReload((r) => r + 1)} className="shrink-0 gap-1"><RefreshCw className="w-3.5 h-3.5" /> {t('common.retry')}</Button>
            </div>
          )}

          {busy && !data && (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-72 w-full" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/3" />
            </div>
          )}

          {data && items.length === 0 && <p className="text-sm text-stone-500">{t('me.empty')}</p>}

          {data && items.length > 0 && (
            <>
              <div className="min-h-80 w-full">
                {points.length > 0 ? (
                  <ResponsiveContainer width="100%" height={340}>
                    <ScatterChart margin={{ top: 12, right: 24, bottom: 24, left: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                      <XAxis type="number" dataKey="x" name={t('me.chartX')} domain={[0, 'auto']}
                        label={{ value: t('me.chartX'), position: 'insideBottom', offset: -12, fontSize: 11, fill: '#78716c' }}
                        tick={{ fontSize: 11 }} />
                      <YAxis type="number" dataKey="y" name={t('me.chartY')} width={56}
                        label={{ value: t('me.chartY'), angle: -90, position: 'insideLeft', fontSize: 11, fill: '#78716c' }}
                        tick={{ fontSize: 11 }} />
                      <RTooltip content={<MeScatterTooltip tx={t} />} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <ReferenceLine x={meanQtyThr} stroke="#78716c" strokeDasharray="5 5"
                        label={{ value: `${fmtFixedSI(meanQtyThr, 1)} %`, position: 'top', fontSize: 10, fill: '#78716c' }} />
                      <ReferenceLine y={meanCmThr} stroke="#78716c" strokeDasharray="5 5"
                        label={{ value: fmtEUR(meanCmThr), position: 'right', fontSize: 10, fill: '#78716c' }} />
                      {(['stars', 'plowhorses', 'puzzles', 'dogs'] as const).map((q) => (
                        <Scatter key={q} name={t(`me.q.${q}`)} data={points.filter((p) => p.quadrant === q)}
                          fill={ME_QUADRANT_STYLE[q].dot} fillOpacity={0.75} />
                      ))}
                    </ScatterChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="text-sm text-stone-500 py-16 text-center">{t('me.noRecipe')}</p>
                )}
              </div>
              <p className="text-xs text-stone-500">{t('me.refNote')}</p>
              {unknownCount > 0 && <p className="text-xs text-amber-700">⚠ {t('me.noRecipe')} ({t('me.count', { n: unknownCount })})</p>}
            </>
          )}
        </CardContent>
      </Card>

      {data && filtered.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-stone-500">{t('me.count', { n: filtered.length })}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="max-h-96 overflow-auto rounded-lg border border-stone-200">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t('me.th.item')}</th>
                    <th className="px-3 py-2 font-medium">{t('me.th.category')}</th>
                    <th className="px-3 py-2 font-medium text-right">{t('me.th.sold')}</th>
                    <th className="px-3 py-2 font-medium text-right">{t('me.th.revenue')}</th>
                    <th className="px-3 py-2 font-medium text-right">{t('me.th.cost')}</th>
                    <th className="px-3 py-2 font-medium text-right">{t('me.th.cm')}</th>
                    <th className="px-3 py-2 font-medium text-right">{t('me.th.fc')}</th>
                    <th className="px-3 py-2 font-medium text-right">{t('me.th.pop')}</th>
                    <th className="px-3 py-2 font-medium">{t('me.th.quadrant')}</th>
                    <th className="px-3 py-2 font-medium">{t('me.th.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((i) => (
                    <tr key={i.id} className="border-t border-stone-100 hover:bg-stone-50/60">
                      <td className="px-3 py-2 font-medium max-w-40 truncate" title={i.name}>{i.name}</td>
                      <td className="px-3 py-2 text-stone-600">{i.category}</td>
                      <td className="px-3 py-2 text-right">{i.qtySold}</td>
                      <td className="px-3 py-2 text-right">{fmtEUR(i.revenue)}</td>
                      <td className="px-3 py-2 text-right">{i.costKnown ? fmtEUR(i.cost) : '—'}</td>
                      <td className="px-3 py-2 text-right font-semibold">{i.costKnown ? fmtEUR(i.cm) : '—'}</td>
                      <td className="px-3 py-2 text-right">{i.costKnown ? `${fmtFixedSI(i.foodCostPct, 1)} %` : '—'}</td>
                      <td className="px-3 py-2 text-right">{fmtFixedSI(i.popShare, 1)} %</td>
                      <td className="px-3 py-2"><Badge variant="outline" className={`whitespace-nowrap ${ME_QUADRANT_STYLE[i.quadrant].badge}`}>{t('me.q.' + i.quadrant)}</Badge></td>
                      <td className="px-3 py-2 text-xs text-stone-600 max-w-56">{t('me.act.' + i.quadrant)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-stone-500">ℹ {t('me.noRecipe')}</p>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

/* ─────────────── OPS-8 v1.71.0 — KDS STATISTIKA PRIPRAVE ─────────────── */

interface KdsStatItem { name: string; count: number; avg: number; min: number; max: number; latePct: number }
/** OPS-10 val 1 (v1.77.0) — per-station breakdown row against its own target */
interface KdsStationRowT { station: 'BAR' | 'KITCHEN'; count: number; avg: number; min: number; max: number; okPct: number; warnPct: number; latePct: number; target: number }
interface KdsStatsResp {
  days: number; generatedAt: string
  kpi: { todayAvgPrep: number; todayCount: number; onTimePct: number; okPct: number; warnPct: number; latePct: number }
  items: KdsStatItem[]
  heatmap: { hour: number; half: number; avg: number; count: number }[]
  delays: { reason: string; count: number }[]
  // OPS-10 val 1 (v1.77.0) — additive: per-station targets (PrepStation.avgPrepTime)
  targets?: { BAR: number; KITCHEN: number }
  stations?: KdsStationRowT[]
  stationConfig?: { id: string; name: string; type: string; bucket: 'BAR' | 'KITCHEN'; avgPrepTime: number }[]
}

const fmtMin = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`)
function kdsHeatClass(avg: number, count: number): string {
  if (!count) return 'bg-stone-100 border border-stone-200'
  if (avg <= 5) return 'bg-emerald-500'
  if (avg <= 10) return 'bg-amber-500'
  return 'bg-rose-500'
}

export function KdsStatsSection({ canEditTargets = false }: { canEditTargets?: boolean }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [days, setDays] = useState<'7' | '14' | '30'>('7')
  const [station, setStation] = useState<'ALL' | 'KITCHEN' | 'BAR'>('ALL')
  const [data, setData] = useState<KdsStatsResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)
  // OPS-10 val 1 — target editing per PrepStation (avgPrepTime, PATCH /api/prep-stations/[id])
  const [targetDraft, setTargetDraft] = useState<Record<string, string>>({})
  const [savingId, setSavingId] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !loaded) return
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const q = `days=${days}${station === 'ALL' ? '' : `&station=${station}`}`
        const d = await api<KdsStatsResp>(`/api/kitchen/stats?${q}`)
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [open, loaded, days, station, reload])

  const load = () => setLoaded(true)

  /** OPS-10 val 1: save edited avgPrepTime for a PrepStation row (1-60 clamp server-side). */
  const saveTarget = async (id: string) => {
    const raw = targetDraft[id]
    if (raw === undefined || raw.trim() === '') return
    const n = Math.round(Number(raw))
    if (!Number.isFinite(n)) return
    setSavingId(id)
    try {
      await api(`/api/prep-stations/${id}`, { method: 'PATCH', body: JSON.stringify({ avgPrepTime: n }) })
      toast({ title: t('kds.stations.saved') })
      setTargetDraft((d) => {
        const next = { ...d }; delete next[id]; return next
      })
      setReload((r) => r + 1)
    } catch (e) {
      toast({ title: String((e as Error).message || e), variant: 'destructive' })
    } finally {
      setSavingId(null)
    }
  }

  const exportCsv = () => {
    if (!data) return
    const d = new Date()
    const rows: (string | number | null)[][] = [
      [t('kds.stats.thItem'), t('kds.stats.thCount'), t('kds.stats.thAvg') + ' (min)', t('kds.stats.thMin') + ' (min)', t('kds.stats.thMax') + ' (min)', t('kds.stats.thLate')],
      ...data.items.map((i) => [i.name, i.count, i.avg, i.min, i.max, i.latePct.toFixed(1)]),
      [],
      [t('kds.stats.heatmap')],
      ['ura', 'pol', t('kds.stats.thAvg') + ' (min)', t('kds.stats.thCount')],
      ...data.heatmap.map((c) => [c.hour, c.half === 0 ? '00' : '30', c.avg, c.count]),
      // OPS-9 val 3 (v1.76.0): delay reasons section (AuditLog KDS_DELAY aggregation)
      [],
      [t('kds.delay.title')],
      [t('kds.delay.colReason'), t('kds.stats.thCount')],
      ...data.delays.map((dl) => [t(`kds.delay.${dl.reason}`), dl.count]),
    ]
    downloadCSV(`kds-statistika-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.csv`, rows)
  }

  const kpi = data?.kpi
  const maxCount = data ? Math.max(1, ...data.heatmap.map((c) => c.count)) : 1

  return (
    <Collapsible open={open} onOpenChange={(v) => { setOpen(v); if (v) load() }}>
      <Card>
        <CardHeader className="pb-2">
          <CollapsibleTrigger asChild>
            <button type="button" className="flex w-full items-center gap-1.5 text-left" aria-expanded={open}>
              <Timer className="w-4 h-4" />
              <CardTitle className="text-base flex-1">{t('kds.stats.title')}</CardTitle>
              <ChevronDown className={`w-4 h-4 text-stone-400 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-4">
            <p className="text-xs text-stone-500">{t('kds.stats.desc')}</p>
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5 w-36">
                <Label htmlFor="kds-stats-days">{t('kds.stats.period')}</Label>
                <Select value={days} onValueChange={(v) => setDays(v as '7' | '14' | '30')}>
                  <SelectTrigger id="kds-stats-days"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7">{t('kds.stats.days7')}</SelectItem>
                    <SelectItem value="14">{t('kds.stats.days14')}</SelectItem>
                    <SelectItem value="30">{t('kds.stats.days30')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 w-40">
                <Label htmlFor="kds-stats-station">{t('kds.stats.station')}</Label>
                <Select value={station} onValueChange={(v) => setStation(v as 'ALL' | 'KITCHEN' | 'BAR')}>
                  <SelectTrigger id="kds-stats-station"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">{t('kds.stats.allStations')}</SelectItem>
                    <SelectItem value="KITCHEN">{t('menu.stationKitchen')}</SelectItem>
                    <SelectItem value="BAR">{t('menu.stationBar')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1" />
              {data && data.items.length > 0 && (
                <Button size="sm" variant="outline" onClick={exportCsv} className="gap-1.5">
                  <Database className="w-3.5 h-3.5" /> {t('kds.stats.exportCsv')}
                </Button>
              )}
            </div>

            {err && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3">
                <p className="text-sm text-red-700">{t('kds.stats.error')} <span className="text-red-500/80">{err}</span></p>
                <Button size="sm" variant="outline" onClick={() => setReload((r) => r + 1)} className="shrink-0 gap-1"><RefreshCw className="w-3.5 h-3.5" /> {t('common.retry')}</Button>
              </div>
            )}

            {busy && (
              <div className="space-y-3" aria-busy="true">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-20" />
                </div>
                <Skeleton className="h-40 w-full" />
              </div>
            )}

            {kpi && (
              <div className="grid gap-3 sm:grid-cols-3">
                <Card><CardContent className="p-4">
                  <p className="text-xs text-stone-500">{t('kds.stats.avgToday')}</p>
                  <p className="text-2xl font-bold">{fmtMin(kpi.todayAvgPrep)}</p>
                </CardContent></Card>
                <Card><CardContent className="p-4">
                  <p className="text-xs text-stone-500">{t('kds.stats.countToday')}</p>
                  <p className="text-2xl font-bold">{kpi.todayCount}</p>
                </CardContent></Card>
                <Card><CardContent className="p-4">
                  <p className="text-xs text-stone-500">{t('kds.stats.onTime')}</p>
                  <p className="text-2xl font-bold">{fmtFixedSI(kpi.onTimePct, 1)} %</p>
                  <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-stone-500">
                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" /> {fmtFixedSI(kpi.okPct, 1)} % {t('kds.stats.ok')}</span>
                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" /> {fmtFixedSI(kpi.warnPct, 1)} % {t('kds.stats.warn')}</span>
                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" /> {fmtFixedSI(kpi.latePct, 1)} % {t('kds.stats.late')}</span>
                  </p>
                </CardContent></Card>
              </div>
            )}

            {kpi && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-stone-500">{t('kds.stats.heatmap')}</p>
                <div className="grid gap-0.5 grid-cols-[repeat(12,minmax(0,1fr))] sm:grid-cols-[repeat(24,minmax(0,1fr))]">
                  {data?.heatmap.map((c) => (
                    <div
                      key={`${c.hour}:${c.half}`}
                      className={`h-5 rounded-sm ${kdsHeatClass(c.avg, c.count)}`}
                      style={{ opacity: c.count ? 0.4 + 0.6 * Math.min(1, c.count / maxCount) : 1 }}
                      title={`${String(c.hour).padStart(2, '0')}:${c.half === 0 ? '00' : '30'} — ${fmtFixedSI(c.avg, 1)} min · ${c.count}×`}
                    />
                  ))}
                </div>
                <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-stone-500">
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> {t('kds.stats.ok')}</span>
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> {t('kds.stats.warn')}</span>
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-rose-500" /> {t('kds.stats.late')}</span>
                </p>
              </div>
            )}

            {data && data.items.length === 0 && !busy && <p className="text-sm text-stone-500">{t('kds.stats.empty')}</p>}

            {data && data.items.length > 0 && (
              <div className="max-h-96 overflow-auto rounded-lg border border-stone-200">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t('kds.stats.thItem')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thCount')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thAvg')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thMin')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thMax')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thLate')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((i) => (
                      <tr key={i.name} className="border-t border-stone-100 hover:bg-stone-50/60">
                        <td className="px-3 py-2 font-medium max-w-48 truncate" title={i.name}>{i.name}</td>
                        <td className="px-3 py-2 text-right">{i.count}</td>
                        <td className="px-3 py-2 text-right font-semibold">{fmtMin(i.avg)}</td>
                        <td className="px-3 py-2 text-right">{fmtMin(i.min)}</td>
                        <td className="px-3 py-2 text-right">{fmtMin(i.max)}</td>
                        <td className="px-3 py-2 text-right">
                          <span className={`inline-block min-w-14 rounded-full px-2 py-0.5 text-xs font-medium ${i.latePct > 25 ? 'bg-rose-100 text-rose-800' : i.latePct > 10 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                            {fmtFixedSI(i.latePct, 1)} %
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* OPS-10 val 1 (v1.77.0): per-station breakdown vs PrepStation target
                (3-dot colors from classifyPrep: ok / warn(<=125 %) / late) */}
            {data && data.stations && data.stations.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-stone-500">{t('kds.stations.title')}</p>
                <div className="overflow-x-auto rounded-lg border border-stone-200">
                  <table className="w-full text-sm">
                    <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
                      <tr>
                        <th className="px-3 py-2 font-medium">{t('kds.stats.station')}</th>
                        <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thCount')}</th>
                        <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thAvg')}</th>
                        <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thLate')}</th>
                        <th className="px-3 py-2 font-medium text-right">{t('kds.stations.target')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.stations.map((sRow) => {
                        // 3-color dot against the station's own target (ok / warn / late by avg)
                        const dotCls = sRow.count === 0
                          ? 'bg-stone-300'
                          : sRow.avg <= sRow.target
                            ? 'bg-emerald-500'
                            : sRow.avg <= sRow.target * 1.25
                              ? 'bg-amber-500'
                              : 'bg-rose-500'
                        const cfg = data.stationConfig?.find((c) => c.bucket === sRow.station)
                        const draft = cfg ? targetDraft[cfg.id] : undefined
                        return (
                          <tr key={sRow.station} className="border-t border-stone-100 hover:bg-stone-50/60">
                            <td className="px-3 py-2 font-medium whitespace-nowrap">
                              <span className={`mr-1.5 inline-block h-2.5 w-2.5 rounded-full ${dotCls}`} aria-hidden />
                              {sRow.station === 'BAR' ? t('menu.stationBar') : t('menu.stationKitchen')}
                              {cfg && <span className="ml-1 text-xs font-normal text-stone-400">{cfg.name}</span>}
                            </td>
                            <td className="px-3 py-2 text-right">{sRow.count}</td>
                            <td className="px-3 py-2 text-right font-semibold">{sRow.count > 0 ? fmtMin(sRow.avg) : '—'}</td>
                            <td className="px-3 py-2 text-right">
                              <span className={`inline-block min-w-14 rounded-full px-2 py-0.5 text-xs font-medium ${sRow.latePct > 25 ? 'bg-rose-100 text-rose-800' : sRow.latePct > 10 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                                {fmtFixedSI(sRow.latePct, 1)} %
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right">
                              {cfg && canEditTargets ? (
                                <span className="inline-flex items-center justify-end gap-1">
                                  <Input
                                    type="number"
                                    min={1}
                                    max={60}
                                    className="h-7 w-16 text-right text-xs"
                                    value={draft ?? String(cfg.avgPrepTime)}
                                    aria-label={t('kds.stations.target')}
                                    onChange={(e) => setTargetDraft((d) => ({ ...d, [cfg.id]: e.target.value }))}
                                    onKeyDown={(e) => { if (e.key === 'Enter') void saveTarget(cfg.id) }}
                                  />
                                  {draft !== undefined && draft !== String(cfg.avgPrepTime) && (
                                    <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={savingId === cfg.id} onClick={() => void saveTarget(cfg.id)}>
                                      {savingId === cfg.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />} {t('kds.stations.save')}
                                    </Button>
                                  )}
                                </span>
                              ) : (
                                <span className="text-stone-600">{fmtMin(sRow.target)}</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-stone-500">
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" /> {t('kds.stats.ok')}</span>
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" /> {t('kds.stats.warn')}</span>
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" /> {t('kds.stats.late')}</span>
                </p>
              </div>
            )}

            {/* OPS-9 val 3 (v1.76.0): delay reasons (AuditLog KDS_DELAY) — catalog table + counts */}
            {data && data.delays.length > 0 && (
              <div className="max-h-96 overflow-y-auto rounded-lg border border-stone-200">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t('kds.delay.colReason')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('kds.stats.thCount')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.delays.map((dl) => (
                      <tr key={dl.reason} className="border-t border-stone-100 hover:bg-stone-50/60">
                        <td className="px-3 py-2 font-medium">{t(`kds.delay.${dl.reason}`)}</td>
                        <td className="px-3 py-2 text-right font-semibold">{dl.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}

/* ─────────────── Issue #17 (v1.106.0) — FOOD-COST VARIANCE (actual vs theoretical) ─────────────── */

/**
 * Issue #17 (P1/P2): actual vs theoretical food cost report card.
 * Server engine + formulas: src/lib/food-cost-variance.ts (single source of
 * truth shared by UI, API and CSV export). All visible text via i18n keys
 * (fc.*) — no hardcoded strings.
 */

interface FcItem {
  inventoryItemId: string; name: string; category: string; unit: string
  locationId: string | null; locationName: string
  openingQty: number; openingBasis: 'stocktake' | 'ledger'; openingStocktakeId: string | null
  closingQty: number; closingBasis: 'stocktake' | 'ledger'; closingStocktakeId: string | null
  receiptsQty: number; productionQty: number
  theoreticalQty: number; actualUsageQty: number; varianceQty: number
  waste: { qty: number; value: number | null }
  prepConsumption: { qty: number; value: number | null }
  returns: { qty: number; value: number | null }
  saleShortfall: { qty: number; value: number | null }
  inventoryCorrection: { qty: number; value: number | null }
  unexplained: { qty: number; value: number | null }
  price: number | null; priceBasis: 'period_avg' | 'last_supplier_price' | 'current_cost' | 'unknown'
  priorPrice: number | null; priceChangeImpact: number | null
  theoreticalValue: number | null; actualValue: number | null; varianceValue: number | null
  saleOrderNumbers: number[]; receiptDocs: string[]; wasteReasons: string[]; stocktakeIds: string[]
  unitMismatch: boolean; recipeChangedSinceFrom: boolean; ledgerSaleQty: number
}
interface FcResp {
  from: string; to: string; generatedAt: string; currency: string
  salesBasis: 'paid_at'; recipeBasis: 'current'
  netSales: number
  kpi: {
    actualFoodCostValue: number | null; theoreticalFoodCostValue: number | null; varianceValue: number | null
    actualFoodCostPct: number | null; theoreticalFoodCostPct: number | null
    variancePctOfTheoretical: number | null; variancePctOfSales: number | null
    wasteValue: number | null; wasteSharePct: number | null
  }
  totals: {
    theoreticalQty: number; actualUsageQty: number; varianceQty: number; receiptsQty: number
    productionQty: number; wasteQty: number; prepQty: number; returnsQty: number
    shortfallQty: number; correctionQty: number; unexplainedQty: number; purchaseValue: number | null
  }
  items: FcItem[]
  byCategory: { category: string; theoreticalValue: number | null; actualValue: number | null; varianceValue: number | null; wasteValue: number | null; unexplainedValue: number | null }[]
  byLocation: { locationId: string | null; locationName: string; theoreticalValue: number | null; actualValue: number | null; varianceValue: number | null; unexplainedValue: number | null }[]
  soldWithoutRecipe: { menuItemId: string; name: string; qtySold: number; revenue: number }[]
  dataQuality: {
    incompleteData: boolean; reasons: string[]
    openingBasis: 'stocktake' | 'ledger'; closingBasis: 'stocktake' | 'ledger'
    hasOpeningStocktake: boolean; hasClosingStocktake: boolean
    itemsWithUnknownPrice: number; itemsWithUnitMismatch: number
    soldMenuItemsWithoutRecipe: number; recipesPossiblyChanged: number; transactionsTruncated: boolean
  }
  notes: string[]
}

const FC_Q_REASON_KEYS: Record<string, string> = {
  no_opening_stocktake: 'fc.q.noOpen',
  no_closing_stocktake: 'fc.q.noClose',
  items_with_unknown_price: 'fc.q.noPrice',
  unit_mismatch: 'fc.q.unit',
  sold_menu_items_without_recipe: 'fc.q.noRecipe',
  recipes_possibly_changed: 'fc.q.recipeChanged',
  transactions_truncated: 'fc.q.truncated',
  no_items_in_scope: 'fc.q.noItems',
}

const FC_BASIS_LABEL: Record<string, string> = {
  stocktake: 'fc.basis.stocktake',
  ledger: 'fc.basis.ledger',
  period_avg: 'fc.price.periodAvg',
  last_supplier_price: 'fc.price.lastSupplier',
  current_cost: 'fc.price.currentCost',
  unknown: 'fc.price.unknown',
}

function fcQty(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  return Math.abs(n) >= 100 ? fmtFixedSI(n, 1) : String(n)
}

function fcPct(n: number | null | undefined): string {
  return n == null ? '—' : `${fmtFixedSI(n, 1)} %`
}

/** Small component chips for non-zero variance components. */
function FcComponentChips({ it, t }: { it: FcItem; t: (k: string) => string }) {
  const chips: { label: string; cls: string; title: string }[] = []
  if (it.waste.qty !== 0) chips.push({ label: `${t('fc.c.waste')} ${fcQty(it.waste.qty)}`, cls: 'bg-rose-50 text-rose-700 border-rose-200', title: t('fc.c.wasteHint') })
  if (it.prepConsumption.qty !== 0) chips.push({ label: `${t('fc.c.prep')} ${fcQty(it.prepConsumption.qty)}`, cls: 'bg-violet-50 text-violet-700 border-violet-200', title: t('fc.c.prepHint') })
  if (it.returns.qty !== 0) chips.push({ label: `${t('fc.c.returns')} ${fcQty(it.returns.qty)}`, cls: 'bg-sky-50 text-sky-700 border-sky-200', title: t('fc.c.returnsHint') })
  if (it.saleShortfall.qty !== 0) chips.push({ label: `${t('fc.c.shortfall')} ${fcQty(it.saleShortfall.qty)}`, cls: 'bg-amber-50 text-amber-700 border-amber-200', title: t('fc.c.shortfallHint') })
  if (it.inventoryCorrection.qty !== 0) chips.push({ label: `${t('fc.c.correction')} ${fcQty(it.inventoryCorrection.qty)}`, cls: 'bg-stone-100 text-stone-700 border-stone-200', title: t('fc.c.correctionHint') })
  if (it.unexplained.qty !== 0) chips.push({ label: `${t('fc.c.unexplained')} ${fcQty(it.unexplained.qty)}`, cls: 'bg-orange-100 text-orange-800 border-orange-300', title: t('fc.c.unexplainedHint') })
  if (chips.length === 0) return <span className="text-xs text-stone-400">—</span>
  return (
    <div className="flex flex-wrap gap-1">
      {chips.map((c, i) => (
        <Badge key={i} variant="outline" className={`whitespace-nowrap text-xs ${c.cls}`} title={c.title}>{c.label}</Badge>
      ))}
    </div>
  )
}

export function FoodCostVarianceCard() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const now = new Date()
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const [from, setFrom] = useState(monthStart.toISOString().slice(0, 10))
  const [to, setTo] = useState(now.toISOString().slice(0, 10))
  const [data, setData] = useState<FcResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState<FcItem | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true); setErr('')
      try {
        const locQ = loc ? `&locationId=${encodeURIComponent(loc)}` : ''
        const d = await api<FcResp>(`/api/reports/food-cost?from=${from}&to=${to}${locQ}`)
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [from, to, reload, loc])

  const downloadCsv = async () => {
    try {
      const token = getToken()
      const locQ = loc ? `&locationId=${encodeURIComponent(loc)}` : ''
      const res = await fetch(`/api/reports/food-cost?from=${from}&to=${to}&format=csv${locQ}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(await res.text())
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `food-cost-varianca-${from}_${to}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      toast({ description: t('fc.csvErr') })
    }
  }

  const k = data?.kpi
  const dq = data?.dataQuality

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base flex items-center gap-2">
              <Scale className="w-4 h-4 text-stone-500" aria-hidden />
              {t('fc.title')}
            </CardTitle>
            <p className="mt-1 text-xs text-stone-500 max-w-2xl">{t('fc.desc')}</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid gap-1">
              <Label htmlFor="fc-from" className="text-xs text-stone-500">{t('fc.from')}</Label>
              <Input id="fc-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 w-36 text-xs" />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="fc-to" className="text-xs text-stone-500">{t('fc.to')}</Label>
              <Input id="fc-to" type="date" value={to} min={from} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setTo(e.target.value)} className="h-8 w-36 text-xs" />
            </div>
            <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setReload((n) => n + 1)} disabled={busy}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden />} {t('fc.load')}
            </Button>
            {data && (
              <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={downloadCsv}>
                <Download className="w-3.5 h-3.5" aria-hidden /> {t('fc.csv')}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {err && <p className="text-sm text-red-700" role="alert">{err}</p>}
        {busy && !data && (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        )}

        {data && (
          <>
            {/* KPI row */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-lg border border-stone-200 p-3">
                <p className="text-xs text-stone-500">{t('fc.kpi.actual')}</p>
                <p className="mt-1 text-lg font-semibold">{k?.actualFoodCostValue != null ? fmtEUR(k.actualFoodCostValue) : '—'}</p>
                <p className="text-xs text-stone-500">{t('fc.kpi.ofSales')}: {fcPct(k?.actualFoodCostPct)}</p>
              </div>
              <div className="rounded-lg border border-stone-200 p-3">
                <p className="text-xs text-stone-500">{t('fc.kpi.theoretical')}</p>
                <p className="mt-1 text-lg font-semibold">{k?.theoreticalFoodCostValue != null ? fmtEUR(k.theoreticalFoodCostValue) : '—'}</p>
                <p className="text-xs text-stone-500">{t('fc.kpi.ofSales')}: {fcPct(k?.theoreticalFoodCostPct)}</p>
              </div>
              <div className={`rounded-lg border p-3 ${(k?.varianceValue ?? 0) > 0 ? 'border-amber-200 bg-amber-50/60' : 'border-emerald-200 bg-emerald-50/60'}`}>
                <p className="text-xs text-stone-500">{t('fc.kpi.variance')}</p>
                <p className={`mt-1 text-lg font-semibold ${(k?.varianceValue ?? 0) > 0 ? 'text-amber-800' : 'text-emerald-800'}`}>
                  {k?.varianceValue != null ? fmtEUR(k.varianceValue) : '—'}
                </p>
                <p className="text-xs text-stone-500">{t('fc.kpi.vsTheoretical')}: {fcPct(k?.variancePctOfTheoretical)}</p>
              </div>
              <div className="rounded-lg border border-stone-200 p-3">
                <p className="text-xs text-stone-500">{t('fc.kpi.waste')}</p>
                <p className="mt-1 text-lg font-semibold">{k?.wasteValue != null ? fmtEUR(k.wasteValue) : '—'}</p>
                <p className="text-xs text-stone-500">{t('fc.kpi.wasteShare')}: {fcPct(k?.wasteSharePct)}</p>
              </div>
            </div>

            {/* data quality + honesty notes */}
            {dq?.incompleteData && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="status">
                <p className="font-semibold flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" aria-hidden /> {t('fc.q.title')}</p>
                <ul className="mt-1.5 list-disc pl-5 space-y-0.5">
                  {dq.reasons.map((r) => (
                    <li key={r}>{t(FC_Q_REASON_KEYS[r] || 'fc.q.other')}{r.startsWith('items_') || r.startsWith('sold_') || r.startsWith('recipes_') ? ` (${t('fc.q.count')})` : ''}</li>
                  ))}
                </ul>
                <p className="mt-1.5">{t('fc.q.disclaimer')}</p>
                {!dq.hasOpeningStocktake || !dq.hasClosingStocktake ? <p className="mt-1">{t('fc.q.ledgerCaveat')}</p> : null}
              </div>
            )}
            <p className="text-xs text-stone-500">ℹ {t('fc.basisNote')} · {t('fc.recipeNote')}</p>

            {/* top deviations table */}
            {data.items.length === 0 ? (
              <p className="text-sm text-stone-500">{t('fc.empty')}</p>
            ) : (
              <div className="max-h-96 overflow-y-auto rounded-lg border border-stone-200">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500 z-10">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t('fc.th.item')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('fc.th.theoretical')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('fc.th.actual')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('fc.th.variance')}</th>
                      <th className="px-3 py-2 font-medium">{t('fc.th.components')}</th>
                      <th className="px-3 py-2 font-medium text-right">{t('fc.th.price')}</th>
                      <th className="px-3 py-2 font-medium">{t('fc.th.flags')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((it) => (
                      <tr key={it.inventoryItemId} className="border-t border-stone-100 hover:bg-stone-50/60 cursor-pointer" onClick={() => setSel(it)}>
                        <td className="px-3 py-2 font-medium max-w-44 truncate" title={it.name}>{it.name}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">{fcQty(it.theoreticalQty)} {it.unit}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">{fcQty(it.actualUsageQty)} {it.unit}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <span className={it.varianceQty > 0 ? 'text-amber-700 font-semibold' : it.varianceQty < 0 ? 'text-emerald-700 font-semibold' : ''}>
                            {fcQty(it.varianceQty)} {it.unit}
                          </span>
                          <span className="block text-xs text-stone-500">{it.varianceValue != null ? fmtEUR(it.varianceValue) : '—'}</span>
                        </td>
                        <td className="px-3 py-2"><FcComponentChips it={it} t={t} /></td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {it.price != null ? fmtEUR(it.price) : '—'}
                          <span className="block text-xs text-stone-400">{t(FC_BASIS_LABEL[it.priceBasis])}</span>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            {it.unitMismatch && <Badge variant="outline" className="text-xs bg-amber-50 text-amber-800 border-amber-200" title={t('fc.flag.unitHint')}>{t('fc.flag.unit')}</Badge>}
                            {it.recipeChangedSinceFrom && <Badge variant="outline" className="text-xs bg-violet-50 text-violet-700 border-violet-200" title={t('fc.flag.recipeHint')}>{t('fc.flag.recipe')}</Badge>}
                            {it.priceBasis === 'unknown' && <Badge variant="outline" className="text-xs bg-stone-100 text-stone-600 border-stone-200" title={t('fc.price.unknown')}>{t('fc.flag.price')}</Badge>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* sales without recipe — visible gap, never hidden */}
            {data.soldWithoutRecipe.length > 0 && (
              <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-3 text-xs text-violet-900">
                <p className="font-semibold">{t('fc.noRecipe.title')} ({data.soldWithoutRecipe.length})</p>
                <p className="mt-0.5">{t('fc.noRecipe.desc')}</p>
                <ul className="mt-1 list-disc pl-5">
                  {data.soldWithoutRecipe.slice(0, 8).map((s) => (
                    <li key={s.menuItemId}>{s.name} — {s.qtySold} × · {fmtEUR(s.revenue)}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* per-location breakdown (central roles / multi-location) */}
            {data.byLocation.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {data.byLocation.map((l) => (
                  <Badge key={l.locationId || '_'} variant="outline" className="whitespace-nowrap">
                    {l.locationName}: {t('fc.kpi.variance')} {l.varianceValue != null ? fmtEUR(l.varianceValue) : '—'}
                    {l.unexplainedValue != null ? ` · ${t('fc.c.unexplained')} ${fmtEUR(l.unexplainedValue)}` : ''}
                  </Badge>
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>

      {/* drilldown dialog — full evidence for one ingredient */}
      <Dialog open={sel !== null} onOpenChange={(v) => { if (!v) setSel(null) }}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          {sel && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 flex-wrap">
                  {sel.name}
                  <Badge variant="outline" className="text-xs">{sel.category}</Badge>
                  {sel.locationName && <Badge variant="outline" className="text-xs">{sel.locationName}</Badge>}
                </DialogTitle>
              </DialogHeader>
              <div className="grid gap-3 text-sm">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <div className="rounded-sm border border-stone-200 p-2">
                    <p className="text-xs text-stone-500">{t('fc.d.opening')}</p>
                    <p className="font-semibold">{fcQty(sel.openingQty)} {sel.unit}</p>
                    <p className="text-xs text-stone-400">{t(FC_BASIS_LABEL[sel.openingBasis])}{sel.openingStocktakeId ? ` · ${sel.openingStocktakeId.slice(0, 10)}` : ''}</p>
                  </div>
                  <div className="rounded-sm border border-stone-200 p-2">
                    <p className="text-xs text-stone-500">{t('fc.d.receipts')}</p>
                    <p className="font-semibold">{fcQty(sel.receiptsQty)} {sel.unit}</p>
                    <p className="text-xs text-stone-400">{t('fc.d.production')}: {fcQty(sel.productionQty)}</p>
                  </div>
                  <div className="rounded-sm border border-stone-200 p-2">
                    <p className="text-xs text-stone-500">{t('fc.d.closing')}</p>
                    <p className="font-semibold">{fcQty(sel.closingQty)} {sel.unit}</p>
                    <p className="text-xs text-stone-400">{t(FC_BASIS_LABEL[sel.closingBasis])}{sel.closingStocktakeId ? ` · ${sel.closingStocktakeId.slice(0, 10)}` : ''}</p>
                  </div>
                </div>

                <div className="rounded-sm border border-stone-200 p-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-stone-500">{t('fc.d.theoretical')}</p>
                    <p className="font-semibold">{fcQty(sel.theoreticalQty)} {sel.unit} · {sel.theoreticalValue != null ? fmtEUR(sel.theoreticalValue) : '—'}</p>
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-stone-500">{t('fc.d.actual')}</p>
                    <p className="font-semibold">{fcQty(sel.actualUsageQty)} {sel.unit} · {sel.actualValue != null ? fmtEUR(sel.actualValue) : '—'}</p>
                  </div>
                  <div className="flex items-center justify-between border-t border-stone-100 mt-1 pt-1">
                    <p className="text-xs font-medium">{t('fc.th.variance')}</p>
                    <p className={`font-bold ${sel.varianceQty > 0 ? 'text-amber-700' : sel.varianceQty < 0 ? 'text-emerald-700' : ''}`}>
                      {fcQty(sel.varianceQty)} {sel.unit} · {sel.varianceValue != null ? fmtEUR(sel.varianceValue) : '—'}
                    </p>
                  </div>
                </div>

                <div className="rounded-sm border border-stone-200 p-2">
                  <p className="text-xs text-stone-500 mb-1">{t('fc.d.components')}</p>
                  <table className="w-full text-xs">
                    <tbody>
                      {([
                        ['fc.c.waste', sel.waste],
                        ['fc.c.prep', sel.prepConsumption],
                        ['fc.c.returns', sel.returns],
                        ['fc.c.shortfall', sel.saleShortfall],
                        ['fc.c.correction', sel.inventoryCorrection],
                        ['fc.c.unexplained', sel.unexplained],
                      ] as const).map(([label, c]) => (
                        <tr key={label} className={c.qty !== 0 ? '' : 'text-stone-400'}>
                          <td className="py-0.5 pr-2">{t(label)}</td>
                          <td className="py-0.5 text-right whitespace-nowrap">{fcQty(c.qty)} {sel.unit}</td>
                          <td className="py-0.5 text-right whitespace-nowrap">{c.value != null ? fmtEUR(c.value) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-sm border border-stone-200 p-2 text-xs space-y-0.5">
                  <p className="text-stone-500">{t('fc.d.price')}</p>
                  <p>{sel.price != null ? `${fmtEUR(sel.price)} / ${sel.unit}` : t('fc.price.unknown')} — {t(FC_BASIS_LABEL[sel.priceBasis])}</p>
                  {sel.priceChangeImpact != null && (
                    <p className="text-stone-500">{t('fc.d.priceChange')}: {fmtEUR(sel.priceChangeImpact)} ({sel.priorPrice != null ? fmtEUR(sel.priorPrice) : '—'} → {sel.price != null ? fmtEUR(sel.price) : '—'})</p>
                  )}
                </div>

                <div className="rounded-sm border border-stone-200 p-2 text-xs space-y-1">
                  <p className="text-stone-500">{t('fc.d.evidence')}</p>
                  {sel.saleOrderNumbers.length > 0 && <p>{t('fc.ev.orders')}: {sel.saleOrderNumbers.join(', ')}</p>}
                  {sel.receiptDocs.length > 0 && <p>{t('fc.ev.receipts')}: {sel.receiptDocs.join(', ')}</p>}
                  {sel.wasteReasons.length > 0 && <p>{t('fc.ev.waste')}: {sel.wasteReasons.join(', ')}</p>}
                  {sel.stocktakeIds.length > 0 && <p>{t('fc.ev.stocktakes')}: {sel.stocktakeIds.join(', ')}</p>}
                  {sel.saleOrderNumbers.length + sel.receiptDocs.length + sel.wasteReasons.length + sel.stocktakeIds.length === 0 && (
                    <p className="text-stone-400">{t('fc.ev.none')}</p>
                  )}
                </div>

                <p className="text-xs text-stone-500 border-t border-stone-100 pt-2">{t('fc.q.disclaimer')}</p>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

/* ─────────────── v1.230.0 — TAKSACIJA PIJAČE (pour cost, šank) ───────────────
 *
 * Benchmark Clover/Toast »pour cost« (docs/PRIMERJAVA-VMESNIKOV-2026.md §2):
 * delež nabavne vrednosti prodane pijače v prihodku pijač. Čista FRONTEND
 * agregacija obstoječega /api/menu-engineering (isti vir kot inženiring menija
 * — BOM-aware cena porcije × prodana količina; 0 novih backend poti, isti
 * perm reports.sales). Pijačne kategorije se prepoznajo po imenu (hevronika
 * SL/HR: pijač/pivo/vino/žgane/kava/sok/voda/…); KPI velja za njih, tabela
 * pokaže VSE kategorije z barvnim pasom benchmarka (do 20 % odlično,
 * 20–28 % v okviru, nad 28 % pozor — gostinska praksa za točene pijače). */

const PC_BEVERAGE_HINTS = [
  'pijač', 'pijac', 'pivo', 'piv', 'vino', 'vin', 'žgan', 'vodka', 'whisk', 'gin ',
  'rum ', 'liker', 'šampanj', 'champagn', 'sekt', 'kava', 'kav', 'sok', 'mineraln',
  'voda', 'radler', 'cocktail', 'koktej', 'aperol', 'prosecc', 'brezalkoholn',
  'digestiv', 'aperitiv', 'čaj', 'espres',
]

/** Pure: je kategorija (po imenu) pijačna? (hevronika po imenu, SL/HR praksa) */
export function isBeverageCategory(name: string): boolean {
  const n = (name || '').toLowerCase()
  return PC_BEVERAGE_HINTS.some((h) => n.includes(h))
}

/** Pure: pas benchmarka pour cost — barva + ključ i18n. */
export function pourCostBand(pct: number | null): 'good' | 'ok' | 'warn' | 'unknown' {
  if (pct == null || !Number.isFinite(pct)) return 'unknown'
  if (pct <= 20) return 'good'
  if (pct <= 28) return 'ok'
  return 'warn'
}

const PC_BAND_STYLE: Record<ReturnType<typeof pourCostBand>, string> = {
  good: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  ok: 'bg-amber-100 text-amber-800 border-amber-200',
  warn: 'bg-rose-100 text-rose-800 border-rose-200',
  unknown: 'bg-stone-100 text-stone-600 border-stone-200',
}

export function PourCostCard() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const [days, setDays] = useState<'30' | '60' | '90'>('30')
  const [data, setData] = useState<MeResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const d = await api<MeResp>(`/api/menu-engineering?days=${days}${loc ? `&locationId=${encodeURIComponent(loc)}` : ''}`)
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [days, reload, loc])

  // agregacija po kategorijah: prihodek = Σ postavk, COGS = Σ (cena porcije × količina)
  const byCat = new Map<string, { revenue: number; cogs: number; known: boolean }>()
  for (const it of data?.items ?? []) {
    const agg = byCat.get(it.category) ?? { revenue: 0, cogs: 0, known: false }
    agg.revenue += it.revenue
    if (it.costKnown) {
      agg.cogs += it.cost * it.qtySold
      agg.known = true
    }
    byCat.set(it.category, agg)
  }
  const rows = [...byCat.entries()]
    .map(([name, v]) => ({ name, ...v, pct: v.revenue > 0 && v.known ? (v.cogs / v.revenue) * 100 : null }))
    .sort((a, b) => (b.pct ?? 999) - (a.pct ?? 999))

  const bevRows = rows.filter((r) => isBeverageCategory(r.name))
  const bevRevenue = bevRows.reduce((s, r) => s + r.revenue, 0)
  const bevCogs = bevRows.reduce((s, r) => s + r.cogs, 0)
  const bevPct = bevRevenue > 0 && bevRows.some((r) => r.known) ? (bevCogs / bevRevenue) * 100 : null
  const bevBand = pourCostBand(bevPct)

  return (
    <Card data-region="pour-cost-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-1.5"><Scale className="w-4 h-4" /> {t('pc.title')}</CardTitle>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-500">{t('pc.desc')}</p>
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={(v) => setDays(v as '30' | '60' | '90')}>
              <SelectTrigger className="h-8 w-28" aria-label={t('me.period')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="30">{t('me.days30')}</SelectItem>
                <SelectItem value="60">{t('me.days60')}</SelectItem>
                <SelectItem value="90">{t('me.days90')}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => setReload((x) => x + 1)} aria-label={t('common.refresh')}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
        {!err && rows.length === 0 && !busy && <p className="text-sm text-stone-500">{t('pc.empty')}</p>}

        {rows.length > 0 && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-lg border border-stone-200 p-3">
                <p className="text-xs text-stone-500">{t('pc.kpi')}</p>
                <p className={`text-2xl font-bold ${bevBand === 'good' ? 'text-emerald-700' : bevBand === 'ok' ? 'text-amber-700' : bevBand === 'warn' ? 'text-rose-700' : ''}`}>
                  {bevPct == null ? '—' : `${fmtFixedSI(bevPct, 1)} %`}
                </p>
                {bevRows.length === 0 && <p className="text-xs text-stone-400">{t('pc.noBeverage')}</p>}
              </div>
              <div className="rounded-lg border border-stone-200 p-3">
                <p className="text-xs text-stone-500">{t('pc.revenue')}</p>
                <p className="text-2xl font-bold">{fmtEUR(bevRevenue)}</p>
              </div>
              <div className="rounded-lg border border-stone-200 p-3">
                <p className="text-xs text-stone-500">{t('pc.cogs')}</p>
                <p className="text-2xl font-bold">{fmtEUR(bevCogs)}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline" className={PC_BAND_STYLE.good}>{t('pc.bandGood')}</Badge>
              <Badge variant="outline" className={PC_BAND_STYLE.ok}>{t('pc.bandOk')}</Badge>
              <Badge variant="outline" className={PC_BAND_STYLE.warn}>{t('pc.bandWarn')}</Badge>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-stone-500">
                    <th className="py-2 pr-2 font-medium">{t('me.th.category')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('pc.revenue')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('pc.cogs')}</th>
                    <th className="py-2 pr-2 font-medium text-right">Pour cost</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const band = pourCostBand(r.pct)
                    return (
                      <tr key={r.name} className="border-b border-stone-100 last:border-0">
                        <td className="py-2 pr-2">
                          <span className="flex items-center gap-1.5">
                            {r.name}
                            {isBeverageCategory(r.name) && <Badge className="bg-sky-100 text-sky-800" variant="outline">{t('pc.beverage')}</Badge>}
                          </span>
                        </td>
                        <td className="py-2 pr-2 text-right tabular-nums">{fmtEUR(r.revenue)}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{r.known ? fmtEUR(r.cogs) : '—'}</td>
                        <td className="py-2 pr-2 text-right">
                          {r.pct != null
                            ? <Badge variant="outline" className={PC_BAND_STYLE[band]}>{fmtFixedSI(r.pct, 1)} %</Badge>
                            : <span className="text-stone-400">—</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-stone-400">{t('pc.note')}</p>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/* ─────────────── v1.233.0 — UČINKOVITOST NATAKARJEV (staff performance) ───────────────
   PRIMERJAVA-VMESNIKOV-2026 §11 (sveža raziskava oktober 2026): Lightspeed
   november 2025 »staff performance insights« / Toast »server scorecards« —
   vodilni POS-i imajo ploščad prodaje po natakarju; vir: PLAČANA naročila
   (GET /api/reports/staff-performance, čista agregacija lib/staff-performance). */

interface SpRow {
  employeeId: string | null
  name: string
  orders: number
  revenue: number
  avgTicket: number
  tips: number
  share: number
}
interface SpResp {
  periodDays: number
  since: string
  generatedAt: string
  rows: SpRow[]
  totals: { orders: number; revenue: number; tips: number; avgTicket: number }
}

export function StaffPerformanceCard() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const [days, setDays] = useState<'7' | '30' | '90'>('7')
  const [data, setData] = useState<SpResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const d = await api<SpResp>(`/api/reports/staff-performance?days=${days}${loc ? `&locationId=${encodeURIComponent(loc)}` : ''}`)
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [days, reload, loc])

  const maxRev = Math.max(1, ...(data?.rows ?? []).map((r) => r.revenue))

  return (
    <Card data-region="staff-performance-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-1.5"><Users className="w-4 h-4" /> {t('sp.title')}</CardTitle>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-500">{t('sp.desc')}</p>
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={(v) => setDays(v as '7' | '30' | '90')}>
              <SelectTrigger className="h-8 w-28" aria-label={t('me.period')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">{t('sp.days7')}</SelectItem>
                <SelectItem value="30">{t('me.days30')}</SelectItem>
                <SelectItem value="90">{t('me.days90')}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => setReload((x) => x + 1)} aria-label={t('common.refresh')}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
        {!err && (data?.rows.length ?? 0) === 0 && !busy && <p className="text-sm text-stone-500">{t('sp.empty')}</p>}

        {(data?.rows.length ?? 0) > 0 && data && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-stone-500">
                    <th className="py-2 pr-2 font-medium">{t('sp.waiter')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('sp.orders')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('sp.revenue')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('sp.avgTicket')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('sp.tips')}</th>
                    <th className="py-2 pr-2 font-medium text-right">{t('sp.share')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.employeeId ?? 'none'} data-region="sp-row" className="border-b border-stone-100 last:border-0">
                      <td className="py-2 pr-2 font-medium">{r.name || t('sp.unassigned')}</td>
                      <td className="py-2 pr-2 text-right tabular-nums">{r.orders}</td>
                      <td className="py-2 pr-2 text-right tabular-nums">
                        <span className="flex items-center justify-end gap-2">
                          <span className="hidden sm:block h-1.5 w-16 rounded-full bg-stone-100 overflow-hidden" aria-hidden>
                            <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${Math.round((r.revenue / maxRev) * 100)}%` }} />
                          </span>
                          {fmtEUR(r.revenue)}
                        </span>
                      </td>
                      <td className="py-2 pr-2 text-right tabular-nums">{fmtEUR(r.avgTicket)}</td>
                      <td className="py-2 pr-2 text-right tabular-nums">{r.tips > 0 ? fmtEUR(r.tips) : '—'}</td>
                      <td className="py-2 pr-2 text-right tabular-nums">{fmtFixedSI(r.share * 100, 0)} %</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-stone-200 font-semibold">
                    <td className="py-2 pr-2">{t('sp.total')}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{data.totals.orders}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{fmtEUR(data.totals.revenue)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{fmtEUR(data.totals.avgTicket)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{data.totals.tips > 0 ? fmtEUR(data.totals.tips) : '—'}</td>
                    <td className="py-2 pr-2 text-right">100 %</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-xs text-stone-400">{t('sp.desc')}</p>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/* ─────────────── v1.250.0 — TEMPO VPOGLEDI (mize + servisne luknje) ───────────────
   PRIMERJAVA-VMESNIKOV-2026 §24 (TEMPO INSIGHTS VAL; Lightspeed junij 2026
   Tempo »service insights«: »tables with the most empty time and orders with
   the longest service gaps«): dopolnilo KDS statistikam (postavka/postaja) —
   ta kartica gleda MIZO/NAROČILO end-to-end. Vir: GET /api/reports/tempo
   (čista agregacija lib/tempo-insights, 0 DDL). */

interface TempoTableRowUi {
  tableId: string
  label: string
  locationName: string
  orders: number
  serviceMin: number
  occupiedMin: number
  emptyMin: number
  utilization: number
  avgTurnMin: number | null
  revenue: number
}
interface TempoGapRowUi {
  orderId: string
  orderNumber: number
  tableLabel: string | null
  waiter: string
  createdAt: number
  paidAt: number | null
  entryToFireMin: number | null
  firstReadyMin: number | null
  fullServiceMin: number | null
  turnMin: number | null
}
interface TempoResp {
  periodDays: number
  since: string
  generatedAt: string
  tables: TempoTableRowUi[]
  gaps: {
    rows: TempoGapRowUi[]
    stats: {
      orders: number
      measured: number
      unknownReady: number
      medianFullServiceMin: number | null
      medianFirstReadyMin: number | null
      medianEntryToFireMin: number | null
      medianTurnMin: number | null
    }
  }
}



/** Minute (nullable) → »1 h 23 min« / »45 min« / »—« (tempo kartica; obstoječi
 *  fmtMin zgoraj je KDS statistika in ne nosi null vrednosti). */
function fmtTempoMin(min: number | null | undefined): string {
  if (min == null || !Number.isFinite(min)) return '—'
  const m = Math.round(min)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const rest = m % 60
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`
}

export function TempoInsightsCard() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const [days, setDays] = useState<'7' | '30' | '90'>('7')
  const [data, setData] = useState<TempoResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const locQ = loc ? `&locationId=${encodeURIComponent(loc)}` : ''
        const d = await api<TempoResp>(`/api/reports/tempo?days=${days}${locQ}`)
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [days, reload, loc])

  const exportCsv = () => {
    if (!data) return
    const rows: (string | number | null)[][] = [
      [t('tempo.tablesTitle')],
      [t('tempo.th.table'), t('tempo.th.empty'), t('tempo.th.util') + ' (%)', t('tempo.th.orders'), t('tempo.th.turn') + ' (min)', t('tempo.th.revenue')],
      ...data.tables.map((r) => [
        r.locationName ? `${r.label} (${r.locationName})` : r.label,
        Math.round(r.emptyMin), Math.round(r.utilization * 100), r.orders,
        r.avgTurnMin == null ? '—' : Math.round(r.avgTurnMin), r.revenue.toFixed(2),
      ]),
      [],
      [t('tempo.gapsTitle')],
      [t('tempo.order'), t('tempo.th.table'), t('urnik.employee'), t('tempo.gap.full') + ' (min)', t('tempo.gap.first') + ' (min)', t('tempo.gap.entry') + ' (min)', t('tempo.gap.turn') + ' (min)'],
      ...data.gaps.rows.map((r) => [
        r.orderNumber, r.tableLabel ?? t('tempo.noTable'), r.waiter || '—',
        r.fullServiceMin == null ? '—' : Math.round(r.fullServiceMin),
        r.firstReadyMin == null ? '—' : Math.round(r.firstReadyMin),
        r.entryToFireMin == null ? '—' : Math.round(r.entryToFireMin),
        r.turnMin == null ? '—' : Math.round(r.turnMin),
      ]),
    ]
    downloadCSV(`tempo-vpogledi-${days}dni.csv`, rows)
  }

  const tables = data?.tables ?? []
  const hasService = tables.some((r) => r.serviceMin > 0)
  const gaps = data?.gaps
  const gapRows = gaps?.rows ?? []
  const stats = gaps?.stats

  return (
    <Card data-region="tempo-insights-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-1.5"><Hourglass className="w-4 h-4" /> {t('tempo.title')}</CardTitle>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-500">{t('tempo.desc')}</p>
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={(v) => setDays(v as '7' | '30' | '90')}>
              <SelectTrigger className="h-8 w-28" aria-label={t('me.period')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">{t('sp.days7')}</SelectItem>
                <SelectItem value="30">{t('me.days30')}</SelectItem>
                <SelectItem value="90">{t('me.days90')}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => setReload((x) => x + 1)} aria-label={t('common.refresh')}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            </Button>
            {data && gapRows.length > 0 && (
              <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={exportCsv}>
                <Download className="w-3.5 h-3.5" /> CSV
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
        {!err && busy && !data && <Skeleton className="h-24 w-full" />}

        {!err && data && (
          <>
            {/* 1) MIZE Z NAJVEČ PRAZNIM ČASOM */}
            <section aria-label={t('tempo.tablesTitle')}>
              <div className="flex items-center gap-1.5 mb-1">
                <Gauge className="w-4 h-4 text-stone-500" />
                <h3 className="text-sm font-semibold">{t('tempo.tablesTitle')}</h3>
              </div>
              <p className="text-xs text-stone-400 mb-2">{t('tempo.tablesInfo')}</p>
              {tables.length === 0 && <p className="text-sm text-stone-500">{t('tempo.noTables')}</p>}
              {tables.length > 0 && !hasService && <p className="text-sm text-stone-500">{t('tempo.noService')}</p>}
              {tables.length > 0 && hasService && (
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white">
                      <tr className="border-b text-left text-xs text-stone-500">
                        <th className="py-2 pr-2 font-medium">{t('tempo.th.table')}</th>
                        <th className="py-2 pr-2 font-medium text-right">{t('tempo.th.empty')}</th>
                        <th className="py-2 pr-2 font-medium text-right">{t('tempo.th.util')}</th>
                        <th className="py-2 pr-2 font-medium text-right">{t('tempo.th.orders')}</th>
                        <th className="py-2 pr-2 font-medium text-right">{t('tempo.th.turn')}</th>
                        <th className="py-2 pr-2 font-medium text-right">{t('tempo.th.revenue')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tables.map((r) => (
                        <tr key={r.tableId} data-region="tempo-table-row" className="border-b border-stone-100 last:border-0">
                          <td className="py-2 pr-2 font-medium">
                            {r.label}
                            {r.locationName && <span className="ml-1 text-xs text-stone-400">({r.locationName})</span>}
                          </td>
                          <td className="py-2 pr-2 text-right tabular-nums">{r.serviceMin > 0 ? fmtTempoMin(r.emptyMin) : '—'}</td>
                          <td className="py-2 pr-2 text-right tabular-nums">
                            <span className="flex items-center justify-end gap-2">
                              <span className="hidden sm:block h-1.5 w-16 rounded-full bg-stone-100 overflow-hidden" aria-hidden>
                                <span
                                  className={`block h-full rounded-full ${r.utilization >= 0.6 ? 'bg-emerald-600' : r.utilization >= 0.25 ? 'bg-amber-500' : 'bg-rose-500'}`}
                                  style={{ width: `${Math.round(r.utilization * 100)}%` }}
                                />
                              </span>
                              {r.serviceMin > 0 ? `${Math.round(r.utilization * 100)} %` : '—'}
                            </span>
                          </td>
                          <td className="py-2 pr-2 text-right tabular-nums">{r.orders}</td>
                          <td className="py-2 pr-2 text-right tabular-nums">{fmtTempoMin(r.avgTurnMin)}</td>
                          <td className="py-2 pr-2 text-right tabular-nums">{r.revenue > 0 ? fmtEUR(r.revenue) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* 2) NAJDALJŠE SERVISNE LUKNJE */}
            <section aria-label={t('tempo.gapsTitle')}>
              <div className="flex items-center gap-1.5 mb-1">
                <Timer className="w-4 h-4 text-stone-500" />
                <h3 className="text-sm font-semibold">{t('tempo.gapsTitle')}</h3>
              </div>
              <p className="text-xs text-stone-400 mb-2">{t('tempo.gapsInfo')}</p>
              {(stats?.orders ?? 0) === 0 && <p className="text-sm text-stone-500">{t('tempo.empty')}</p>}
              {(stats?.orders ?? 0) > 0 && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mb-3">
                    <div className="rounded-lg border border-stone-200 p-2.5" data-region="tempo-stat">
                      <p className="text-xs text-stone-500">{t('tempo.stat.medianFull')}</p>
                      <p className="text-lg font-bold tabular-nums">{fmtTempoMin(stats?.medianFullServiceMin ?? null)}</p>
                    </div>
                    <div className="rounded-lg border border-stone-200 p-2.5">
                      <p className="text-xs text-stone-500">{t('tempo.stat.medianTurn')}</p>
                      <p className="text-lg font-bold tabular-nums">{fmtTempoMin(stats?.medianTurnMin ?? null)}</p>
                    </div>
                    <div className="rounded-lg border border-stone-200 p-2.5">
                      <p className="text-xs text-stone-500">{t('tempo.stat.measured')}</p>
                      <p className="text-lg font-bold tabular-nums">{stats?.measured ?? 0}<span className="text-xs font-normal text-stone-400"> / {stats?.orders ?? 0}</span></p>
                    </div>
                    <div className="rounded-lg border border-stone-200 p-2.5">
                      <p className="text-xs text-stone-500">{t('tempo.stat.unknown')}</p>
                      <p className="text-lg font-bold tabular-nums">{stats?.unknownReady ?? 0}</p>
                    </div>
                  </div>
                  {gapRows.length === 0 && <p className="text-sm text-stone-500">{t('tempo.noMeasured')}</p>}
                  {gapRows.length > 0 && (
                    <div className="space-y-1.5 max-h-96 overflow-y-auto">
                      {gapRows.map((r) => (
                        <div key={r.orderId} data-region="tempo-gap-row" className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 px-3 py-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium truncate">
                              {t('tempo.order')} #{r.orderNumber} · {r.tableLabel ?? t('tempo.noTable')}
                              {r.waiter && <span className="font-normal text-stone-500"> · {r.waiter}</span>}
                            </p>
                            <p className="text-xs text-stone-500">
                              {t('tempo.gap.first')}: {fmtTempoMin(r.firstReadyMin)} · {t('tempo.gap.entry')}: {fmtTempoMin(r.entryToFireMin)} · {t('tempo.gap.turn')}: {fmtTempoMin(r.turnMin)}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-base font-bold tabular-nums" title={t('tempo.gap.full')}>{fmtTempoMin(r.fullServiceMin)}</p>
                            <p className="text-xs text-stone-400">{t('tempo.gap.full')}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/* ─────────────── GAPWAVE v1.311.0 — VIRI IN KAMPANJE (sources) ───────────────
   PRIMERJAVA §41 (POSitive »By source: dine-in, takeaway, website, aggregator —
   with campaign UTM tags«): plačana naročila po kanalu (orderSource), tipu
   (type) in UTM kampanjah prvega stika (Order.utmJson — DDL). Vir:
   GET /api/reports/sources (ista osnova paid_at kot food-cost); kampanje so
   graceful prazne dokler lastik ne klikne /api/admin/migrate-utm. */

interface VirRow { source: string; orders: number; total: number }
interface VirTypeRow { type: string; orders: number; total: number }
interface VirCampaignRow { key: string; source: string; medium: string; campaign: string; content: string; orders: number; total: number }
interface VirResp {
  from: string
  to: string
  generatedAt: string
  totals: { orders: number; total: number }
  bySource: VirRow[]
  byType: VirTypeRow[]
  byCampaign: VirCampaignRow[]
  campaignsAvailable: boolean
}

const VIR_SOURCES = ['pos', 'qr', 'kiosk', 'web', 'delivery']
const VIR_TYPES: Record<string, string> = {
  'dine-in': 'order.type.DINE_IN',
  takeaway: 'order.type.TAKEAWAY',
  delivery: 'order.type.DELIVERY',
}

export function SourcesCard() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const [days, setDays] = useState<'7' | '30' | '90'>('30')
  const [data, setData] = useState<VirResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const to = new Date()
        const from = new Date(Date.now() - (Number(days) - 1) * 24 * 60 * 60 * 1000)
        const fmt = (d: Date) => d.toISOString().slice(0, 10)
        const d = await api<VirResp>(`/api/reports/sources?from=${fmt(from)}&to=${fmt(to)}${loc ? `&locationId=${encodeURIComponent(loc)}` : ''}`)
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [days, reload, loc])

  const srcLabel = (s: string) => (VIR_SOURCES.includes(s) ? t(`vir.src.${s}`) : s)
  const typeLabel = (ty: string) => (VIR_TYPES[ty] ? t(VIR_TYPES[ty]) : ty)

  // DDL A.5 / POROCILA §4: »kampanje v virih (card + CSV)« — izvoz kartice
  // (vzorec tempo/menu-engineering, gumb z literalom CSV = brez novih i18n).
  const exportCsv = () => {
    if (!data) return
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    const to = new Date()
    const from = new Date(Date.now() - (Number(days) - 1) * 24 * 60 * 60 * 1000)
    const rows: (string | number | null)[][] = [
      [t('vir.title')],
      [t('me.period'), `${iso(from)} – ${iso(to)}`],
      [],
      [t('vir.orders'), data.totals.orders],
      [t('vir.revenue'), data.totals.total.toFixed(2)],
      [],
      [t('vir.srcTitle')],
      [t('vir.colSource'), t('vir.orders'), t('vir.revenue')],
      ...data.bySource.map((r) => [srcLabel(r.source), r.orders, r.total.toFixed(2)]),
      [],
      [t('vir.typeTitle')],
      [t('vir.colType'), t('vir.orders'), t('vir.revenue')],
      ...data.byType.map((r) => [typeLabel(r.type), r.orders, r.total.toFixed(2)]),
      [],
      [t('vir.campaignsTitle')],
      [t('vir.campaign'), t('vir.orders'), t('vir.revenue')],
      ...data.byCampaign.map((r) => [r.key, r.orders, r.total.toFixed(2)]),
    ]
    if (!data.campaignsAvailable) rows.push([], [t('vir.campaignsOff')])
    downloadCSV(`viri-kampanje_${iso(from)}_${iso(to)}.csv`, rows)
  }

  return (
    <Card data-region="sources-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-1.5"><Gauge className="w-4 h-4" /> {t('vir.title')}</CardTitle>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-500">{t('vir.desc')}</p>
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={(v) => setDays(v as '7' | '30' | '90')}>
              <SelectTrigger className="h-8 w-28" aria-label={t('me.period')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">{t('sp.days7')}</SelectItem>
                <SelectItem value="30">{t('me.days30')}</SelectItem>
                <SelectItem value="90">{t('me.days90')}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => setReload((x) => x + 1)} aria-label={t('common.refresh')}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            </Button>
            <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={!data || data.totals.orders === 0} onClick={exportCsv} data-region="sources-csv">
              <Download className="w-3.5 h-3.5" /> CSV
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
        {!err && data && data.totals.orders === 0 && !busy && <p className="text-sm text-stone-500">{t('vir.empty')}</p>}
        {/* E (revizija DDL klika): DDL namig je viden TUDI ob praznem obdobju —
            prej se je skril znotraj bloka orders>0 in lastnik na praznem mesecu
            ni videl, zakaj so kampanje prazne. */}
        {!err && data && data.totals.orders === 0 && !busy && !data.campaignsAvailable && (
          <p className="text-xs text-stone-500">{t('vir.campaignsOff')}</p>
        )}

        {data && data.totals.orders > 0 && (
          <>
            <div className="flex flex-wrap gap-4 text-sm">
              <div>
                <p className="text-xs text-stone-500">{t('vir.orders')}</p>
                <p className="text-lg font-bold tabular-nums">{data.totals.orders}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">{t('vir.revenue')}</p>
                <p className="text-lg font-bold tabular-nums">{fmtEUR(data.totals.total)}</p>
              </div>
            </div>

            <section>
              <h3 className="text-sm font-semibold mb-1">{t('vir.srcTitle')}</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-stone-500">
                    <th className="py-1.5 pr-2 font-medium">{t('vir.colSource')}</th>
                    <th className="py-1.5 pr-2 font-medium text-right">{t('vir.orders')}</th>
                    <th className="py-1.5 pr-2 font-medium text-right">{t('vir.revenue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.bySource.map((r) => (
                    <tr key={r.source} data-region="vir-source-row" className="border-b border-stone-100 last:border-0">
                      <td className="py-1.5 pr-2 font-medium">{srcLabel(r.source)}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{r.orders}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{fmtEUR(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section>
              <h3 className="text-sm font-semibold mb-1">{t('vir.typeTitle')}</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-stone-500">
                    <th className="py-1.5 pr-2 font-medium">{t('vir.colType')}</th>
                    <th className="py-1.5 pr-2 font-medium text-right">{t('vir.orders')}</th>
                    <th className="py-1.5 pr-2 font-medium text-right">{t('vir.revenue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byType.map((r) => (
                    <tr key={r.type} data-region="vir-type-row" className="border-b border-stone-100 last:border-0">
                      <td className="py-1.5 pr-2 font-medium">{typeLabel(r.type)}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{r.orders}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{fmtEUR(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section>
              <h3 className="text-sm font-semibold mb-1">{t('vir.campaignsTitle')}</h3>
              {!data.campaignsAvailable && <p className="text-xs text-stone-500">{t('vir.campaignsOff')}</p>}
              {data.campaignsAvailable && data.byCampaign.length === 0 && <p className="text-xs text-stone-500">{t('vir.noCampaigns')}</p>}
              {data.campaignsAvailable && data.byCampaign.length > 0 && (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-stone-500">
                      <th className="py-1.5 pr-2 font-medium">{t('vir.campaign')}</th>
                      <th className="py-1.5 pr-2 font-medium text-right">{t('vir.orders')}</th>
                      <th className="py-1.5 pr-2 font-medium text-right">{t('vir.revenue')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byCampaign.map((r) => (
                      <tr key={r.key} data-region="vir-campaign-row" className="border-b border-stone-100 last:border-0">
                        {/* E: content (oglaševalska kreativa) je pod ključem kot
                            podnaslov — brez novega i18n ključa (vrednost je surovi
                            UTM podatek, ne prevod); tooltip ostane za dolge nize. */}
                        <td className="py-1.5 pr-2" title={r.content || undefined}>
                          <span className="font-medium">{r.key}</span>
                          {r.content && <span className="block text-[11px] font-normal text-stone-400">{r.content}</span>}
                        </td>
                        <td className="py-1.5 pr-2 text-right tabular-nums">{r.orders}</td>
                        <td className="py-1.5 pr-2 text-right tabular-nums">{fmtEUR(r.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </>
        )}
      </CardContent>
    </Card>
  )
}


// ── v1.311.1 (revizija dashboard luknj — P1 »Popusti po zaposlenem, razlogu in
// vrsti + primerjava s prejšnjim obdobjem«) ──────────────────────────────────
interface DiscuRowT { key: string; amount: number; uses: number }
interface DiscuRespT {
  from: string
  to: string
  prevFrom: string
  prevTo: string
  totals: { amount: number; uses: number }
  prev: { amount: number; uses: number }
  byStaff: DiscuRowT[]
  byRule: DiscuRowT[]
  byType: DiscuRowT[]
}

/** Sentinela rute za popust brez pravila/razloga (ad-hoc znesek). */
const DISCU_NOREASON = '__noreason__'
const discuRuleLabel = (key: string, t: (k: string) => string) =>
  key === DISCU_NOREASON ? t('discu.noReason') : key

/** Ena pivot tabela (naslov stolpca prek label('__hdr__') — brez skritih ključev). */
function DiscuPivot({ title, rows, label, t }: { title: string; rows: DiscuRowT[]; label: (k: string) => string; t: (k: string) => string }) {
  return (
    <section>
      <h3 className="text-sm font-semibold mb-1">{title}</h3>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-stone-500">
            <th className="py-1.5 pr-2 font-medium">{label('__hdr__')}</th>
            <th className="py-1.5 pr-2 font-medium text-right">{t('discu.thUses')}</th>
            <th className="py-1.5 pr-2 font-medium text-right">{t('discu.thAmount')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-stone-100 last:border-0">
              <td className="py-1.5 pr-2 font-medium">{label(r.key)}</td>
              <td className="py-1.5 pr-2 text-right tabular-nums">{r.uses}</td>
              <td className="py-1.5 pr-2 text-right tabular-nums">{fmtEUR(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

export function DiscountUsageCard() {
  const { t } = useI18n()
  const loc = useLocationFilter()
  const [days, setDays] = useState<'7' | '30' | '90'>('30')
  const [data, setData] = useState<DiscuRespT | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      setBusy(true)
      setErr('')
      try {
        const to = new Date()
        const from = new Date(Date.now() - (Number(days) - 1) * 24 * 60 * 60 * 1000)
        const iso = (d: Date) => d.toISOString().slice(0, 10)
        const d = await api<DiscuRespT>(
          `/api/reports/discounts?from=${iso(from)}&to=${iso(to)}${loc ? `&locationId=${encodeURIComponent(loc)}` : ''}`
        )
        if (alive) setData(d)
      } catch (e) {
        if (alive) setErr(String((e as Error).message || e))
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => { alive = false }
  }, [days, reload, loc])

  const exportCsv = () => {
    if (!data) return
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    const to = new Date()
    const from = new Date(Date.now() - (Number(days) - 1) * 24 * 60 * 60 * 1000)
    const rows: (string | number | null)[][] = [
      [t('discu.title')],
      [t('me.period'), `${data.from} – ${data.to}`],
      [],
      [t('sp.total'), data.totals.amount.toFixed(2), data.totals.uses],
      [t('discu.prev'), data.prev.amount.toFixed(2), data.prev.uses],
      [],
      [t('discu.byStaff')],
      [t('urnik.employee'), t('discu.thUses'), t('discu.thAmount')],
      ...data.byStaff.map((r) => [r.key, r.uses, r.amount.toFixed(2)]),
      [],
      [t('discu.byRule')],
      [t('discu.thRule'), t('discu.thUses'), t('discu.thAmount')],
      ...data.byRule.map((r) => [discuRuleLabel(r.key, t), r.uses, r.amount.toFixed(2)]),
      [],
      [t('discu.byType')],
      [t('discu.thType'), t('discu.thUses'), t('discu.thAmount')],
      ...data.byType.map((r) => [r.key, r.uses, r.amount.toFixed(2)]),
    ]
    downloadCSV(`popusti_${iso(from)}_${iso(to)}.csv`, rows)
  }

  return (
    <Card data-region="discounts-usage-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-1.5 flex-wrap">
          <Percent className="w-4 h-4" /> {t('discu.title')}
          <span className="ml-auto flex items-center gap-2">
            <Select value={days} onValueChange={(v) => setDays(v as '7' | '30' | '90')}>
              <SelectTrigger className="h-7 w-24 text-xs" aria-label={t('me.period')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">{t('sp.days7')}</SelectItem>
                <SelectItem value="30">{t('me.days30')}</SelectItem>
                <SelectItem value="90">{t('me.days90')}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => setReload((x) => x + 1)} aria-label={t('common.refresh')}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            </Button>
            <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={!data || data.totals.uses === 0} onClick={exportCsv} data-region="discounts-csv">
              <Download className="w-3.5 h-3.5" /> CSV
            </Button>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-stone-500">{t('discu.desc')}</p>
        {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
        {!err && data && data.totals.uses === 0 && !busy && <p className="text-sm text-stone-500">{t('discu.empty')}</p>}
        {data && data.totals.uses > 0 && (
          <>
            <div className="flex flex-wrap gap-4 text-sm">
              <div>
                <p className="text-xs text-stone-500">{t('sp.total')}</p>
                <p className="text-lg font-bold tabular-nums">{fmtEUR(data.totals.amount)} · {data.totals.uses} {t('discu.thUses').toLowerCase()}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">{t('acct.xzCompare')} ({data.prevFrom} – {data.prevTo})</p>
                <p className="text-lg font-bold tabular-nums">
                  {data.prev.uses > 0 ? `${fmtEUR(data.prev.amount)} · ${data.prev.uses} ${t('discu.thUses').toLowerCase()}` : t('acct.xzNoPrev')}
                </p>
              </div>
            </div>
            <DiscuPivot t={t} title={t('discu.byStaff')} rows={data.byStaff} label={(k) => (k === '__hdr__' ? t('urnik.employee') : k)} />
            <DiscuPivot t={t} title={t('discu.byRule')} rows={data.byRule} label={(k) => (k === '__hdr__' ? t('discu.thRule') : discuRuleLabel(k, t))} />
            <DiscuPivot t={t} title={t('discu.byType')} rows={data.byType} label={(k) => (k === '__hdr__' ? t('discu.thType') : k)} />
          </>
        )}
      </CardContent>
    </Card>
  )
}
