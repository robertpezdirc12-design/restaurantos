// Repro: ali LanguageToggle klik DEJANSKO prevede besedilo? (happy-dom + React)
//
// ROČNO ORODJE (ni del CI suite): happy-dom NI v package.json/bun.lock (kot
// playwright za lang-repro.mjs), zato `@ts-nocheck` — CI tsc nima modula.
// Poganjanje: `npm install --no-save happy-dom && bun scripts/lang-toggle-repro.tsx`
// @ts-nocheck
import { Window } from 'happy-dom'

const win = new Window({ url: 'http://localhost:3000/' })
// happy-dom tipi niso identični lib.dom — globalni setup gre skozi ohlapen most
const g = globalThis as unknown as Record<string, unknown>
g.window = win
g.document = win.document
g.localStorage = win.localStorage
g.navigator = win.navigator
g.HTMLElement = win.HTMLElement
g.Element = win.Element
g.Node = win.Node
g.IS_REACT_ACT_ENVIRONMENT = true

const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { I18nProvider, LanguageToggle, useI18n } = await import('../src/components/i18n')

function Probe() {
  const { t, locale } = useI18n()
  return (
    <div>
      <span data-testid="loc">{locale}</span>
      <span data-testid="title">{t('login.title')}</span>
      <span data-testid="submit">{t('login.submit')}</span>
    </div>
  )
}

const host = win.document.createElement('div')
win.document.body.appendChild(host)
// happy-dom HTMLElement ni DOM Element tipov lib.dom — pod tipovnim mostom
const root = createRoot(host as unknown as Element)

await act(async () => {
  root.render(
    <I18nProvider>
      <LanguageToggle />
      <Probe />
    </I18nProvider>,
  )
})

const read = () => ({
  locale: host.querySelector('[data-testid="loc"]')?.textContent,
  title: host.querySelector('[data-testid="title"]')?.textContent,
  submit: host.querySelector('[data-testid="submit"]')?.textContent,
  lang: win.document.documentElement.lang,
  stored: win.localStorage.getItem('restaurantos.locale'),
  buttons: [...host.querySelectorAll('button')].map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`),
})

console.log('SL stanje:', JSON.stringify(read(), null, 1))

// Klikni HR
const hrBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'HR')
console.log('HR gumb najden:', !!hrBtn)
await act(async () => {
  hrBtn!.dispatchEvent(new win.Event('click', { bubbles: true }))
})
console.log('PO kliku HR:', JSON.stringify(read(), null, 1))

// Klikni DE
const deBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'DE')
await act(async () => {
  deBtn!.dispatchEvent(new win.Event('click', { bubbles: true }))
})
console.log('PO kliku DE:', JSON.stringify(read(), null, 1))
