'use client'

/**
 * Lokalizacija SL/HR ter gostujoče EN/DE/IT in postopno staff prevajanje —
 * React wiring za centralni i18n.
 *
 * - `I18nProvider` — context { locale, setLocale, t } (preklop BREZ reload-a:
 *   le re-render, stanje podatkov ostane — triage zahteva »brez izgube trenutnega dela«);
 * - persistenca: localStorage `restaurantos.locale` (preživi ponovno odprtje + prijavo),
 *   privzeto 'sl' (izvorni jezik aplikacije — §18);
 * - `LanguageToggle` — preklopnik SL | HR | EN | DE | IT (prijava + glava dashboarda).
 *
 * Higiena: `useSyncExternalStore` — SSR/hidracija uporabita strežniški snapshot ('sl'),
 * po hidraciji se preklopi na shranjeno vrednost (brez setState-v-effect in brez
 * hidracijskega razpada).
 */

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, LOCALES, applyDocumentLang, isLocale, normalizeLocale, nounKey, t as coreT, tForm as coreTForm, type Locale } from '@/lib/i18n'

// ── Mikro-store okoli localStorage (isti vzorec kot offline queue) ──
let currentLocale: Locale = DEFAULT_LOCALE
let initialized = false
const listeners = new Set<() => void>()

/**
 * Oznaka za `html lang` na osebnih površinah. Slovarji EN/DE/IT so delni in se
 * osebje prevaja postopno: zajeti ključi uporabljajo izbrani jezik, manjkajoči
 * ključi pa varno padejo na SL. Dokler osebni slovar ni popoln, ne označimo
 * celotnega (mešanega) dokumenta kot enega ciljnega jezika (WCAG 3.1.1).
 * `I18nProvider.t` še vedno uporablja dejanski izbrani locale za vsak ključ.
 */
export function staffUiLocale(l: Locale): Locale {
  return l === 'en' || l === 'de' || l === 'it' ? 'sl' : l
}

/** Pure predicate used by the toggle and its accessibility regression test. */
export function isLanguageTogglePressed(selected: Locale, candidate: Locale): boolean {
  return selected === candidate
}

/** Localized accessible names for the five-language staff toggle. */
export function getLanguageToggleAccessibleLabels(locale: Locale): {
  group: string
  buttons: Record<Locale, string>
} {
  const buttons = {} as Record<Locale, string>
  for (const candidate of LOCALES) {
    // Keep the visible two-letter code in the accessible name (WCAG 2.5.3).
    buttons[candidate] = `${candidate.toUpperCase()} — ${coreT(locale, `guest.lang.${candidate}`)}`
  }
  return { group: coreT(locale, 'guest.lang.aria'), buttons }
}

function loadStoredLocale(): void {
  if (initialized) return
  initialized = true
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY)
    if (isLocale(saved)) {
      currentLocale = saved
    } else {
      // prvi obisk: jezik brskalnika (sl/hr), privzeto sl
      currentLocale = normalizeLocale(navigator.language)
    }
  } catch { /* zasebni način/shramba onemogočena — ostane 'sl' */ }
  applyDocumentLang(staffUiLocale(currentLocale))
}

function subscribe(cb: () => void): () => void {
  loadStoredLocale() // varno tudi ob pozni naročnini
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

function getClientSnapshot(): Locale {
  loadStoredLocale()
  return currentLocale
}

function getServerSnapshot(): Locale {
  return DEFAULT_LOCALE
}

export function setStoredLocale(l: Locale): void {
  loadStoredLocale()
  if (l === currentLocale) return
  currentLocale = l
  try { localStorage.setItem(LOCALE_STORAGE_KEY, l) } catch { /* ignoriraj */ }
  applyDocumentLang(staffUiLocale(l))
  listeners.forEach((cb) => cb())
}

// ── Provider ──
interface I18nContextValue {
  locale: Locale
  setLocale: (l: Locale) => void
  t: (key: string, vars?: Record<string, string | number>) => string
  /** QA-val v1.268.0 — prevod predloge »{n} {w}« s pravilno množinsko obliko
   *  samostalnika (SL dvojina/množina, HR paucal): tN('tables.seats', 'mesto', 3)
   *  → »3 mesta«. Samostalnik živi v slovarjih (noun.<id>.<oblika>). */
  tN: (key: string, noun: string, n: number, vars?: Record<string, string | number>) => string
  /** QA-val v1.270.0 — CELO-predložne množinske variante (glagolska soglasnost!):
   *  tF('hh.unpaidWarn', 2) → »2 postavki nista poslani v kuhinjo!« — oblika
   *  se ne da sestaviti iz {w} delov, zato živi kot <key>.1/.2/.34/.n v slovarjih. */
  tF: (key: string, n: number, vars?: Record<string, string | number>) => string
  /** QA-val v1.270.0 — DVOJEZIČNA predloga z dvema samostalnikoma in dvema številoma:
   *  tN2('ent.rcCount', 'prihodCent', 2, 'postaja', 3) → »2 prihodkovna centra · 3 postaje«
   *  ({n}+{w} iz prvega para, {m}+{x} iz drugega; vars povozi nazadnje). */
  tN2: (key: string, nounN: string, n: number, nounM: string, m: number, vars?: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  t: (key, vars) => coreT(DEFAULT_LOCALE, key, vars),
  tN: (key, noun, n, vars) => coreT(DEFAULT_LOCALE, key, { n, w: coreT(DEFAULT_LOCALE, nounKey(noun, n)), ...vars }),
  tF: (key, n, vars) => coreTForm(DEFAULT_LOCALE, key, n, vars),
  tN2: (key, nounN, n, nounM, m, vars) => coreT(DEFAULT_LOCALE, key, { n, w: coreT(DEFAULT_LOCALE, nounKey(nounN, n)), m, x: coreT(DEFAULT_LOCALE, nounKey(nounM, m)), ...vars }),
})

export function I18nProvider({ children }: { children: ReactNode }) {
  const locale = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot)

  const setLocale = useCallback((l: Locale) => setStoredLocale(l), [])

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key, vars) => coreT(locale, key, vars),
      tN: (key, noun, n, vars) => coreT(locale, key, { n, w: coreT(locale, nounKey(noun, n)), ...vars }),
      tF: (key, n, vars) => coreTForm(locale, key, n, vars),
      tN2: (key, nounN, n, nounM, m, vars) => coreT(locale, key, { n, w: coreT(locale, nounKey(nounN, n)), m, x: coreT(locale, nounKey(nounM, m)), ...vars }),
    }),
    [locale, setLocale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}

/**
 * Jezikovni preklopnik — vseh pet jezikov (SL/HR/EN/DE/IT), na prijavi in v
 * glavi dashboarda. Locale se shrani po napravi; sprememba takoj rerenderira
 * UI brez reloada.
 *
 * EN/DE/IT imajo polno pokritost gostujočih površin, osebje pa je vključeno v
 * postopnih prevajalskih valovih (glej docs §8/worklog). `t()` za prevedene
 * ključe uporabi izbrani locale; neprevedeni staff ključi varno padejo na SL.
 */
export function LanguageToggle({ className }: { className?: string }) {
  const { locale, setLocale } = useI18n()
  const accessibleLabels = getLanguageToggleAccessibleLabels(locale)
  const pressed = (l: Locale): boolean => isLanguageTogglePressed(locale, l)
  return (
    <div
      className={`os-language-toggle inline-flex items-center rounded-lg border border-stone-200 bg-white p-0.5 text-xs font-semibold ${className || ''}`}
      role="group"
      aria-label={accessibleLabels.group}
    >
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={pressed(l)}
          aria-label={accessibleLabels.buttons[l]}
          onClick={() => setLocale(l)}
          className={`rounded-md px-1.5 sm:px-2 py-1 transition ${
            pressed(l)
              ? 'bg-emerald-700 text-white shadow-sm'
              : 'text-stone-600 hover:text-stone-900'
          }`}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  )
}
