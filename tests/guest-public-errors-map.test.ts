/**
 * Varuh preslikav JAVNIH API napak (2026-11-28, TIER1).
 *
 * Zakaj: `guestApiErrorKey` preslikava surove SL nize javnih API-jev v i18n
 * ključe. Neznani niz se prikaže SUROVO (oblikovano „nikoli ne strmoglavi") —
 * kar pomeni, da tuj gost na /r, /m, /s, /pay ali /kiosk vidi slovensko
 * besedilo. Izmerjeni primer: „Povezava za rezervacije ne obstaja ali je
 * izklopljena." ni bil v tabeli, ključ `resv.public.notFound` pa je obstajal
 * v vseh petih jezikih — samo preslikave je manjkalo.
 *
 * Test SKENIRA vse `fail('…')` nize v vseh `route.ts` datotekah pod
 * `src/app/api/public` in zahteva, da je vsak niz bodisi
 *   (a) preslikan (guestApiErrorKey vrne ključ), bodisi
 *   (b) na DOKUMENTIRANEM allowlistu z razlogom (S2S klici, klient validacija,
 *       dedicated UI, znana manjkajoča preslikava).
 *
 * Allowlist je POVRATNO vezan: če se niz iz rute umakne, allowlist postane
 * zastarel in test pade — brez tiho gnijočih izjem.
 */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { guestApiErrorKey } from '../src/components/guest-i18n'

const ROOT = resolve(__dirname, '..')
const API_ROOT = join(ROOT, 'src', 'app', 'api', 'public')

/** Dokumentirane izjeme: niz → razlog, zakaj preslikava ni potrebna. */
const ALLOW: Record<string, string> = {
  // Stripe → nas (S2S): telesa odgovora gost nikoli ne vidi
  'Neveljavna zahteva.': 'stripe webhook — S2S podpisni verify, nevidno gostu',
  'Zahteva je prevelika.': 'stripe webhook — S2S limit telesa, nevidno gostu',
  'Stripe webhook ni konfiguriran.': 'stripe webhook — S2S konfiguracijska napaka (ops), nevidno gostu',
  'Neveljaven podpis.': 'stripe webhook — S2S podpis, nevidno gostu',
  'Neveljaven dogodek.': 'stripe webhook — S2S event oblika, nevidno gostu',
  // Klient validacija forme /r (HTML atributi zrcalijo strežniška pravila —
  // brskalnik zavre oddajo PRED klicem, surovi niz je dosegljiv samo prek
  // onemogočenega JS-a ali ročnega API klica)
  'Ime je obvezno (vsaj 2 znaki).': 'klient validacija: required + minLength=2 na resv-name',
  'Telefonska številka je obvezna.': 'klient validacija: required + minLength=5 na resv-phone',
  'Neveljaven e-poštni naslov.': 'klient validacija: type=email + pattern na resv-email',
  // Klient validacija ni mogoča — format ključi, ki jih UI sam ne more poslati
  // (dayChips/slot iz lastnega stanja) — dosegljivi samo z ročnim posegom v URL
  'Neveljaven datum.': 'format check samo; UI pošlje lastne veljavne dnevne ključe',
  'Neveljaven čas.': 'format check samo; UI pošlje lastne veljavne termske ključe',
  // Dedicated prevedeni UI — surovi niz nikoli ne pride do zaslona
  'Etiketa ne obstaja.': 'label stran: vsak !res.ok → dedicated lbl.public notFoundUI (prevedeno)',
  'Logotip ni na voljo.': 'BrandLogo: onError skrije sliko (tiho), niz se ne izriše',
  // ZNANA MANJKLJIVOST — zahteva NOV ključ `resv.public.slotTaken` in s tem
  // val (pin-i velikosti slovarja4347 + verzija + worklog registri). Surovi
  // SL niz je za zdaj manjši zlo od zavajajoče ponovitve istega termina.
  'Termin je žal pravkar zasedel drug gost. Izberite drug termin.': 'ZNANA MANJKLJIVOST: nov ključ sledi v verzjskem valu (pins4347)',
}

function routeFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...routeFiles(p))
    else if (entry.name === 'route.ts') out.push(p)
  }
  return out
}

function failStrings(src: string): string[] {
  const out: string[] = []
  const re = /fail\(\s*'((?:[^'\\]|\\.)*)'/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) out.push(m[1])
  return out
}

describe('varuh: vsak fail() javnih rut ima preslikavo ali dokumentirano izjemo', () => {
  const files = routeFiles(API_ROOT)
  const all = [...new Set(files.flatMap((f) => failStrings(readFileSync(f, 'utf8'))))].sort()

  test('zajem deluje: rute so najdene in vsebujejo fail() nize', () => {
    // izmerjeno2026-11-28:13 route.ts +63 unikatnih nizov
    expect(files.length).toBeGreaterThanOrEqual(13)
    expect(all.length).toBeGreaterThanOrEqual(50)
  })

  test('vsak niz je preslikan ali na allowlistu (brez surovega SL pri tujcu)', () => {
    const nepreslikani = all.filter((s) => !(s in ALLOW) && guestApiErrorKey(s) === null)
    expect(nepreslikani).toEqual([])
  })

  test('allowlist je brez zastarelih izjem (niz še obstaja v rutah)', () => {
    const zastarele = Object.keys(ALLOW).filter((s) => !all.includes(s))
    expect(zastarele).toEqual([])
  })

  test('vsaka izjema ima nedoločen razlog', () => {
    for (const [niz, razlog] of Object.entries(ALLOW)) {
      expect(razlog.length, `izjema brez razloga: ${niz}`).toBeGreaterThan(10)
    }
  })

  test('ključne preslikave TIER1 so žive (regresijski zankar)', () => {
    expect(guestApiErrorKey('Povezava za rezervacije ne obstaja ali je izklopljena.')).toBe('resv.public.notFound')
    expect(guestApiErrorKey('Preveč zahtevkov. Poskusite čez minuto.')).toBe('guest.error.rateLimited')
    expect(guestApiErrorKey('Preveč poskusov rezervacije. Počakajte trenutek.')).toBe('guest.error.rateLimited')
    expect(guestApiErrorKey('Plačilo prek povezave v tem načinu ni na voljo — prosite osebje za plačilo na blagajni.')).toBe('pay.unavailable')
  })
})