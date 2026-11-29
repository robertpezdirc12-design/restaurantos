'use client'

/**
 * Javna demo stran (POSitive-pariteta, v1.310.0) — en klik v demo sejo.
 *
 * Uporablja ISTO pot kot gumb »Vstop brez gesla« na prijavnem zaslonu:
 *   POST /api/auth/demo-login (vrata + burst limit10/min po IP) → httpOnly
 *   seja prek Set-Cookie; v localStorage gredo SAMO prikazni podatki
 *   (ro_user) + značka ro_demo (vidna označba v glavi dashboarda).
 * Žetona NE shranjujemo (Issue #90) — ista pogodba kot src/app/page.tsx.
 *
 * Stran je namenoma tanka: trženjska predstavitev + CTA; varnostna logika
 * (vrata, MFA, rate limit) živi izključno v strežniškem demo-login handlerju.
 */
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { I18nProvider, LanguageToggle, useI18n } from '@/components/i18n'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Loader2, Play, ChefHat, Boxes, Receipt } from 'lucide-react'

function DemoInner() {
  const { t } = useI18n()
  const router = useRouter()
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    fetch('/api/auth/demo-login')
      .then((r) => r.json())
      .then((d: { enabled?: boolean }) => setOpen(d.enabled !== false))
      .catch(() => setOpen(true))
  }, [])

  async function enter() {
    setErr('')
    setBusy(true)
    try {
      const res = await fetch('/api/auth/demo-login', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      const data = await res.json().catch(() => ({})) as { error?: string; employee?: { id: string; name: string; email: string; role: string; locationId?: string | null; permissions?: string[] } }
      if (!res.ok || !data.employee) {
        setErr(data.error || t('login.demoFailed'))
        return
      }
      // Issue #90: žeton NE v localStorage (httpOnly piškotek); samo prikaz + značka.
      const { permissions: _p, ...demoEmployeeForUi } = data.employee
      localStorage.setItem('ro_user', JSON.stringify(demoEmployeeForUi))
      localStorage.setItem('ro_demo', '1')
      localStorage.removeItem('ro_bootstrap')
      localStorage.removeItem('ro_token')
      router.push('/dashboard')
    } catch {
      setErr(t('login.connection'))
    } finally {
      setBusy(false)
    }
  }

  const features = [
    { icon: ChefHat, title: t('guest.demo.f1t'), body: t('guest.demo.f1b') },
    { icon: Boxes, title: t('guest.demo.f2t'), body: t('guest.demo.f2b') },
    { icon: Receipt, title: t('guest.demo.f3t'), body: t('guest.demo.f3b') },
  ] as const

  return (
    <main className="min-h-screen bg-stone-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-3xl space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-stone-900">{t('guest.demo.title')}</h1>
            <p className="mt-1 text-stone-600">{t('guest.demo.sub')}</p>
          </div>
          <LanguageToggle />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          {features.map((f) => (
            <Card key={f.title}>
              <CardContent className="p-4 space-y-2">
                <f.icon className="w-5 h-5 text-emerald-700" aria-hidden />
                <h2 className="font-semibold text-stone-900 text-sm">{f.title}</h2>
                <p className="text-xs text-stone-600 leading-relaxed">{f.body}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card className="border-emerald-200 bg-emerald-50/60">
          <CardContent className="p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4 justify-between">
            <div className="space-y-1">
              <Button size="lg" className="bg-emerald-700 hover:bg-emerald-800 text-white" disabled={!open || busy} onClick={() => void enter()}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />} {t('guest.demo.cta')}
              </Button>
              <p className="text-xs text-stone-600">{t('guest.demo.note')}</p>
              {!open && <p className="text-xs font-medium text-red-700">{t('guest.demo.closed')}</p>}
              {err && <p className="text-xs font-medium text-red-700">{err}</p>}
            </div>
            <p className="text-xs text-stone-500 max-w-xs">{t('guest.demo.disclaimer')}</p>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}

export default function DemoPage() {
  return (
    <I18nProvider>
      <DemoInner />
    </I18nProvider>
  )
}
