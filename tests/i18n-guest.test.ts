/**
 * Testi i18n za GOSTUJOČE strani (33-b — audit §65/§193: kiosk + QR meni;
 * 49 — customer display, zadnji ostanek audit §137).
 *
 * Acceptance:
 *  - pariteta SL/HR slovarjev za sekcijo 33-b ('guest.*' ključi — identičen set v obeh);
 *  - HR vrednosti niso prazne in se razlikujejo od SL (razen dokumentiranih skupnih izrazov);
 *  - preslikava statusov naročil (javni API vrača fiksne SL nize) v i18n ključe;
 *  - regresija: prevedena besedila se ne vrnejo v trdo kodirano obliko na
 *    gostujočih straneh (kiosk + QR meni + display), preklopnik jezika je prisoten;
 *  - EN/DE/IT: gostujoče predpone imajo polno pokritost; staff valovi preverjajo
 *    pokritost in placeholderje (`acct.*`, `tips.*`, `waste.*`, `oh.*`, `cmv.*`, `disc.*`, `dost.*`, `haccpPlan.*`, `emp.*` ter staff `lbl.*`, ločeno od `lbl.public.*`).
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { t, nounKey, enGuestGaps, deGuestGaps, itGuestGaps, normalizeLocale, isLocale, htmlLangTag } from '../src/lib/i18n'
import { sl } from '../src/lib/i18n/sl'
import { hr } from '../src/lib/i18n/hr'
import { en } from '../src/lib/i18n/en'
import { de } from '../src/lib/i18n/de'
import { it } from '../src/lib/i18n/it'
import { guestStatusKey, guestApiErrorKey, guestApiErrorText } from '../src/components/guest-i18n'

const GUEST_PREFIX = 'guest.'

function guestKeys(dict: Record<string, string>): string[] {
  return Object.keys(dict).filter((k) => k.startsWith(GUEST_PREFIX)).sort()
}

// Skupni izrazi, ki so v SL in HR vsebinsko identični (dokumentirane izjeme
// za zahtevo »hr se razlikuje od sl«): 'Hvala!', 'Dodaj', 'Aktiviraj kiosk',
// 'Hrana', 'Košarica', 'Tvoja košarica', 'Alergeni: …', 'Alergeni' (OPS-9 v1.76.0
// — naslov filtra je v obeh jezikih naravno enak), '{label}: {n} od 5'
// ter display izrazi, ki so v obeh jezikih naravno enaki (49).
const SHARED_EQUAL = new Set([
  'guest.common.thanks',
  'guest.common.add',
  'guest.common.status',
  'guest.kiosk.activate',
  'guest.menu.allergens',
  'guest.menu.allergenFilter',
  'guest.cart.button',
  'guest.cart.title',
  'guest.feedback.food',
  'guest.feedback.starAria',
  'guest.display.title',
  'guest.display.showScreen',
  'guest.display.connect',
  'guest.display.online',
  'guest.display.unpair',
  'guest.display.welcome',
])

describe('i18n gostov — pariteta slovarjev (sekcija 33-b)', () => {
  test('identičen set guest.* ključev v SL in HR', () => {
    const slKeys = guestKeys(sl)
    const hrKeys = guestKeys(hr)
    expect(slKeys.length).toBeGreaterThan(60) // sekcija obstaja in je korenita
    expect(hrKeys).toEqual(slKeys)
  })

  test('brez praznih vrednosti v guest.* (obe jezika)', () => {
    for (const [locale, dict] of [['sl', sl], ['hr', hr]] as const) {
      for (const k of guestKeys(dict)) {
        expect(dict[k]?.trim().length ?? 0).toBeGreaterThan(0)
        void locale
      }
    }
  })

  test('HR vrednosti se razlikujejo od SL (razen dokumentiranih skupnih izrazov)', () => {
    for (const k of guestKeys(sl)) {
      if (SHARED_EQUAL.has(k)) {
        expect(hr[k]).toBe(sl[k]) // izjema dokumentirana — mora ostati identična
        continue
      }
      expect(hr[k]).not.toBe(sl[k])
    }
  })

  test('dokumentirane izjeme so res identične v vsebini (ni praznih oznak)', () => {
    expect(sl['guest.common.thanks']).toBe('Hvala!')
    expect(hr['guest.common.thanks']).toBe('Hvala!')
    expect(sl['guest.common.add']).toBe('Dodaj')
    expect(hr['guest.common.add']).toBe('Dodaj')
    expect(sl['guest.feedback.food']).toBe('Hrana')
    expect(hr['guest.feedback.food']).toBe('Hrana')
    expect(sl['guest.cart.button']).toBe('Košarica')
    expect(hr['guest.cart.button']).toBe('Košarica')
  })

  test('HR ne vsebuje slovensko-specifičnih guest vrednosti (mešanica jezikov)', () => {
    const sloSpecific = ['V pripravi', 'Pripravljeno', 'Plačano', 'Preklicano', 'Skupaj', 'Znesek',
      'Miza', 'Naročilo', 'Oddaj', 'Pošlji mnenje', 'Vzdušje', 'Storitev', 'DDV', 'Opomba']
    for (const k of guestKeys(hr)) {
      for (const s of sloSpecific) {
        if (hr[k].trim() === s) throw new Error(`HR guest slovar vsebuje slovensko besedilo "${s}" (ključ ${k})`)
      }
    }
  })

  test('t() interpolacija na guest ključih (SL + HR)', () => {
    expect(t('sl', 'guest.menu.tableSelfOrder', { n: 9 })).toBe('Miza 9 · samopostrežno naročanje')
    expect(t('hr', 'guest.menu.tableSelfOrder', { n: 9 })).toBe('Stol 9 · samoposlužno naručivanje')
    expect(t('hr', 'guest.menu.orderDone', { n: 12 })).toBe('Narudžba #broj: 12')
    expect(t('sl', 'guest.menu.orderDone', { n: 12 })).toBe('Naročilo #številka: 12')
    expect(t('hr', 'guest.feedback.starAria', { label: 'Hrana', n: 4 })).toBe('Hrana: 4 od 5')
    expect(t('hr', 'guest.status.preparing')).toBe('U pripremi')
    expect(t('hr', 'guest.common.vat')).toBe('PDV')
    expect(t('hr', 'guest.kiosk.submit')).toBe('Pošalji')
    expect(t('sl', 'guest.kiosk.submit')).toBe('Oddaj')
    // display interpolacija (49)
    expect(t('sl', 'guest.display.vatRate', { rate: 9.5 })).toBe('DDV 9.5 %')
    expect(t('hr', 'guest.display.vatRate', { rate: 9.5 })).toBe('PDV 9.5 %')
    expect(t('sl', 'guest.display.orderNo', { n: 12 })).toBe('Naročilo #12')
    expect(t('hr', 'guest.display.orderNo', { n: 12 })).toBe('Narudžba #12')
  })

  test('display stran je integrirana z guest-i18n (49 — regresija trdo kodiranih)', () => {
    const page = readFileSync(join(import.meta.dir, '../src/app/display/page.tsx'), 'utf8')
    expect(page).toContain('GuestI18nProvider')
    expect(page).toContain('useGuestT')
    expect(page).toContain('GuestLanguageToggle')
    // nobenih novih trdo kodiranih uporabniških nizov (izjeme: tehnični nizi)
    for (const slOnly of ['Dobrodošli!', 'SKUPAJ', 'Uživajte v obroku!', 'Čakam na podatke POS-a']) {
      expect(page).not.toContain(`"${slOnly}`)
      expect(page).not.toContain(`'${slOnly}`)
    }
  })
})

describe('i18n gostov — preslikava statusov (javni API vrača fiksne SL nize)', () => {
  test('GUEST_VISIBLE_ORDER_STATUS nizi → i18n ključi', () => {
    expect(guestStatusKey('prejeto')).toBe('guest.status.received')
    expect(guestStatusKey('v pripravi')).toBe('guest.status.preparing')
    expect(guestStatusKey('pripravljeno')).toBe('guest.status.ready')
    expect(guestStatusKey('postreženo')).toBe('guest.status.served')
    expect(guestStatusKey('plačano')).toBe('guest.status.paid')
    expect(guestStatusKey('preklicano')).toBe('guest.status.cancelled')
  })

  test('rezerva: surove enum vrednosti → isti ključi', () => {
    expect(guestStatusKey('open')).toBe('guest.status.received')
    expect(guestStatusKey('in_progress')).toBe('guest.status.preparing')
    expect(guestStatusKey('ready')).toBe('guest.status.ready')
    expect(guestStatusKey('served')).toBe('guest.status.served')
    expect(guestStatusKey('paid')).toBe('guest.status.paid')
    expect(guestStatusKey('cancelled')).toBe('guest.status.cancelled')
  })

  test('toleranca na velikost črk in presledke; nepoznan status → null', () => {
    expect(guestStatusKey('  Plačano  ')).toBe('guest.status.paid')
    expect(guestStatusKey('PAID')).toBe('guest.status.paid')
    expect(guestStatusKey('neznano stanje')).toBeNull()
    expect(guestStatusKey('')).toBeNull()
    expect(guestStatusKey(undefined as unknown as string)).toBeNull()
  })

  test('preslikani ključi obstajajo v obeh slovarjih (nikoli surov ključ v UI)', () => {
    for (const raw of ['prejeto', 'v pripravi', 'pripravljeno', 'postreženo', 'plačano', 'preklicano']) {
      const k = guestStatusKey(raw)
      expect(k).not.toBeNull()
      expect(sl[k as string]).toBeTruthy()
      expect(hr[k as string]).toBeTruthy()
    }
  })
})

describe('i18n gostov — regresija hardcodiranih besedil (kiosk + QR stran)', () => {
  const root = join(import.meta.dir, '..')
  const read = (p: string) => readFileSync(join(root, p), 'utf8')

  // [trdo kodirano besedilo, i18n ključ] — vrnitev v trdo kodirano obliko = regresija
  const perFile: Record<string, [string, string][]> = {
    'src/app/kiosk/page.tsx': [
      ['Kiosk aktivacija', 'guest.kiosk.title'],
      ['Vnesi ENKRATNO vpisno kodo', 'guest.kiosk.instructions'],
      ['Aktiviraj kiosk', 'guest.kiosk.activate'],
      ['Kiosk ni aktiviran.', 'guest.kiosk.notActivated'],
      ['Aktivacija ni uspela.', 'guest.kiosk.activationFailed'],
      ['Vnesi vpisno kodo (8 števk)', 'guest.kiosk.tokenHint'],
      ['Samopostrežni kiosk — izberi artikle', 'guest.kiosk.subtitle'],
      ['Tvoja številka naročila:', 'guest.kiosk.yourNumber'],
      ['Kiosk se samodejno ponastavi', 'guest.kiosk.autoReset'],
      ['Košarica je prazna — tapni artikel', 'guest.kiosk.cartEmpty'],
      ['npr. brez ledenika', 'guest.kiosk.notePlaceholder'],
      ['plačilo na blagajni', 'guest.common.payAtCashier'],
      ['Ni na voljo', 'guest.common.unavailable'],
      ['neobvezno', 'guest.common.optional'],
      ['Povezava ni dosegljiva.', 'guest.error.unreachable'],
      ['Naročila ni bilo mogoče oddati.', 'guest.error.orderFailed'],
      ['naročilo NI oddano.', 'guest.error.orderNotSubmitted'],
    ],
    'src/app/m/[token]/page.tsx': [
      ['Meni ni na voljo.', 'guest.menu.unavailable'],
      ['Nalagam meni', 'guest.menu.loading'],
      ['Poskusi znova', 'guest.common.retry'],
      ['samopostrežno naročanje', 'guest.menu.tableSelfOrder'],
      ['Brez povezave', 'guest.common.offline'],
      ['Naročilo #številka', 'guest.menu.orderDone'],
      ['Novo naročilo', 'guest.menu.newOrder'],
      ['Trenutno ni na voljo', 'guest.common.unavailableNow'],
      ['Kako je bilo? Pustite nam mnenje', 'guest.feedback.cta'],
      ['Vaše mnenje', 'guest.feedback.title'],
      ['Hvala za mnenje', 'guest.feedback.thanks'],
      ['Komentar (neobvezno)', 'guest.feedback.commentPlaceholder'],
      ['Ime (neobvezno)', 'guest.common.nameOptional'],
      ['Pošlji mnenje', 'guest.feedback.submit'],
      ['Mnenja ni bilo mogoče oddati.', 'guest.feedback.failed'],
      ['mnenje NI oddano.', 'guest.error.feedbackNotSubmitted'],
      ['Tvoja košarica', 'guest.cart.title'],
      ['Seznam brez DDV', 'guest.cart.vatExcl'],
      ['Za klic na ime', 'guest.cart.nameHint'],
      ['Oddaj naročilo', 'guest.cart.submit'],
      ['Oddajam …', 'guest.common.submitting'],
      ['brez doplačila', 'guest.common.noSurcharge'],
      ['Opomba kuhinji', 'guest.common.noteKitchen'],
      ['npr. brez čebule', 'guest.menu.notePlaceholder'],
      ['Alergeni:', 'guest.menu.allergens'],
      ['razpoložljivih artiklov', 'guest.menu.emptyCategory'],
      ['cene vsebujejo DDV', 'guest.menu.vatNote'],
    ],
  }

  for (const [file, pairs] of Object.entries(perFile)) {
    test(`${file}: vsi UI nizi prek t() (brez hardcodirane SL)`, () => {
      const src = read(file)
      for (const [hardcoded, key] of pairs) {
        expect(sl[key]).toBeTruthy() // ključ res obstaja v slovarju
        expect(src).not.toContain(hardcoded) // in ni več trdo kodiran
      }
    })
  }

  test('vse gostovske strani uporabljajo GuestI18nProvider + useGuestT + GuestLanguageToggle', () => {
    for (const file of [
      'src/app/kiosk/page.tsx',
      'src/app/m/[token]/page.tsx',
      'src/app/display/page.tsx', // 49
      'src/app/pay/[token]/page.tsx', // P0-2 v1.85.0
    ]) {
      const src = read(file)
      expect(src).toContain('GuestI18nProvider')
      expect(src).toContain('useGuestT')
      expect(src).toContain('GuestLanguageToggle')
    }
  })

  test('preklopnik jezika: dostopen (aria-pressed, role=group, 44px dotik), deli shrambo z glavno aplikacijo', () => {
    const src = read('src/components/guest-i18n.tsx')
    expect(src).toContain('aria-pressed')
    expect(src).toContain('role="group"')
    expect(src).toContain('min-w-[44px]')
    expect(src).toContain('LOCALE_STORAGE_KEY') // isti ključ localStorage kot dashboard
    expect(src).toContain("['sl', 'hr', 'en', 'de', 'it']") // P1-5 + P3-21: pet jezikov za gosta
  })
})

// ─── P1-5: ANGLEŠČINA ZA GOSTE (delni slovar) ───

describe('i18n gostov — angleščina (P1-5, TRZNA-VRZELI §4)', () => {
  // Ključi, kjer je SL vrednost že angleška (neprevedljiva oznaka) — guest oz
  // v1.314.0 tudi staff ključi, kjer je vsebin identična v vseh jezikih
  // (blagovna znamka, mednarodni izrazi, formati z {n}/{w}/{sum}, —).
  const SHARED_WITH_SL = new Set([
    'guest.display.title', // 'Customer display' v obeh
    'common.app', 'login.pin', 'login.footer', 'tabs.haccp',
    'dash.paidTodayInfo', 'dash.noGuestData', 'dash.footer', 'dash.itemsCount',
    // v1.314.1 val 2: oznake/statusi/formati identični v vseh jezikih
    'header.demoBadge', 'header.offline', 'header.online',
    'menu.catCount', 'menu.stationBar', 'orders.moreItems',
    'tables.elapsedMin', 'tables.guestsShort', 'tables.seats',
    // v1.314.2 val 3: formati/kratice plačila in čakalne vrste
    'payment.eor', 'payment.pointsOf', 'payment.seatShort',
    'wl.leftCount', 'wl.partyN',
    // v1.314.3 val 4: kds formati/kratice identični v EN
    'kds.staleCount', 'kds.guestsShort', 'kds.cfg.inUse',
    'kds.stats.thMin', 'kds.stats.thMax',
    'kds.minutes', 'kds.staleHours',
    // v1.314.5 val 6: proc formati/izposojenke
    'proc.linesCount', 'proc.receiptMany', 'proc.iban',
    // v1.314.6 val 7: payr izposojenke
    'payr.status', 'payr.hash', 'payr.format',
    // v1.314.7 val 8: crm formati/izposojenke/znamke
    'crm.guests.visits', 'crm.guests.sms', 'crm.guests.whatsapp', 'crm.dup.count',
    'crm.campaigns.statsEligible', 'crm.campaigns.statsSent', 'crm.campaigns.statsFailed', 'crm.campaigns.statsUnsub',
    'crm.detail.eligible', 'crm.detail.sent', 'crm.detail.failed', 'crm.detail.unsub',
    'crm.toast.previewEligible', 'crm.toast.previewUnsub',
    'crm.toast.dispatchSent', 'crm.toast.dispatchFailed', 'crm.toast.dispatchSkipped',
    'crm.new.segment',
    // v1.314.9 val 10: trf formati
    'trf.status', 'trf.fromTo',
    // v1.314.10 val 11 (lcov): izposojenke/razponi ur
    'lcov.csv', 'lcov.kpiLabor', 'lcov.kpiSph', 'lcov.colPct',
    'lcov.hoursRangeNight', 'lcov.hoursRangeMorning', 'lcov.hoursRangeAfternoon', 'lcov.hoursRangeEvening',
    // v1.314.11 val 12 (fc): izposojenka
    'fc.csv',
    // v1.314.15 val 16 (inv): EN==SL za 'min' + 'EAN'
    'inv.minShort', 'inv.editEan',
    // v1.314.16 val 17 (callv): EN==SL za '{n} min' (IT prek dedovanja; DE '{n} Min.')
    'callv.card.age',
    // v1.314.17 val 18 (tc): EN==SL za ' ({pay})' (DE/IT v DE setu)
    'tc.okClockOutPay',
    // v1.314.18 val 19 (hh): EN==SL za 'Handheld' + '{n} {w}' + 'EOR: {code}' (DE/IT v DE setu)
    'hh.title', 'hh.unfired', 'hh.orderBarReady', 'hh.eor',
    // v1.314.19 val 20 (ei): EN==SL za 'Status' ×2 (IT 'Stato')
    'ei.filter.status', 'ei.detail.status',
    // v1.314.20 val 21 (mig): predloga '{w}: {n}' je jezikovno nevtralna (samostalnik {w} se prevaja prek noun.*)
    'mig.appliedToast',
    // v1.314.22 val 23 (emp): nevtralni PIN označevalnik in tN predloga s prevedenim samostalnikom
    'emp.bootPinPlaceholder', 'emp.permsCount',
    // v1.314.23 val 24 (haccpPlan): EN 'Minimum' je naraven tehnični izraz; DE/IT ga prevedeta.
    'haccpPlan.rangeMin',
    // v1.314.23 val 24 (haccpPlan): skupna tN predloga; samostalnik se lokalizira prek noun.*
    'haccpPlan.stepsCount',
    // v1.314.24 val 25 (dost): tN predloga ostane skupna; +386 je primer SI telefonske predpone.
    'dost.itemsCount', 'dost.phonePlaceholder',
    // v1.314.25 val 26 (disc): tN predloga ostane skupna; noun.uporaba.* lokalizira samostalnik.
    'disc.uses',
    // v1.314.29 (val 30): skupna tN predloga; samostalnik se lokalizira prek noun.*
    'waste.recordsCount',
  ])

  test('pokritost: 100 % guest.* + pay.* ključev iz SL obstaja v EN', () => {
    expect(enGuestGaps()).toEqual([]) // centralna uveljavljava (src/lib/i18n/index.ts)
    // in enak set v obeh jezikih — noben EN-only ali SL-only gostovski ključ
    const slKeys = Object.keys(sl).filter((k) => k.startsWith('guest.') || k.startsWith('pay.') || k.startsWith('resv.public.')).sort()
    const enKeys = Object.keys(en).filter((k) => k.startsWith('guest.') || k.startsWith('pay.') || k.startsWith('resv.public.')).sort()
    expect(enKeys).toEqual(slKeys)
    expect(enKeys.length).toBeGreaterThan(130) // korenitost: vse 4 javne strani + plačilo
  })

  test('EN vrednosti niso prazne (prevod brez vsebine = mešanica jezikov)', () => {
    for (const [k, v] of Object.entries(en)) {
      if (!v || v.trim() === '') throw new Error(`EN slovar ima prazno vrednost: "${k}"`)
    }
  })

  test('EN vrednosti so resnično angleške (niso SL besedila, razen dokumentiranih)', () => {
    for (const k of Object.keys(en)) {
      if (SHARED_WITH_SL.has(k)) continue
      if (en[k] === sl[k]) throw new Error(`EN vrednost identična SL (neprevedeno): "${k}"`)
    }
  })

  test('zlati prevodi — QR meni / plačilo / statusi / display', () => {
    expect(t('en', 'pay.title')).toBe('Bill payment')
    expect(t('en', 'pay.totalDue')).toBe('Amount due')
    expect(t('en', 'pay.tipCustom')).toBe('Custom (€)')
    expect(t('en', 'guest.menu.selfOrder')).toBe('Self-service ordering')
    expect(t('en', 'guest.cart.submit')).toBe('Submit order')
    expect(t('en', 'guest.status.preparing')).toBe('Preparing')
    expect(t('en', 'guest.display.enjoy')).toBe('Enjoy your meal!')
    expect(t('en', 'guest.kiosk.yourNumber')).toBe('Your order number:')
  })

  test('interpolacija spremenljivk deluje v EN', () => {
    expect(t('en', 'guest.menu.tableSelfOrder', { n: 5 })).toBe('Table 5 · self-service ordering')
    expect(t('en', 'guest.display.orderNo', { n: 12 })).toBe('Order #12')
    expect(t('en', 'guest.feedback.starAria', { label: 'Food', n: 4 })).toBe('Food: 4 of 5')
  })

  test('fallback veriga: nepreveden staff ključ v EN vrne SL (delna pokritost je varna)', () => {
    // v1.314.x: prevedene skupine (val 1–32); set.* je naslednja načrtovana staff predpona.
    expect(en['set.company']).toBeUndefined()
    expect(de['set.company']).toBeUndefined()
    expect(it['set.company']).toBeUndefined()
    expect(t('en', 'set.company')).toBe(sl['set.company'])
    expect(t('en', 'tabs.overview')).toBe(sl['tabs.overview'] ?? t('sl', 'tabs.overview'))
  })

  test('jezikovni ključi preklopnika: vsi trije jeziki imajo imena', () => {
    expect(t('en', 'guest.lang.sl')).toBe('Slovenian')
    expect(t('en', 'guest.lang.hr')).toBe('Croatian')
    expect(t('en', 'guest.lang.en')).toBe('English')
    expect(sl['guest.lang.en']).toBe('Angleščina') // dodan tudi v SL/HR slovarja
    expect(hr['guest.lang.en']).toBe('Engleski')
  })
})


// ─── P3-21: NEMŠČINA + ITALIJANŠČINA ZA GOSTE (delna slovarja, v1.191.0) ───

describe('i18n gostov — DE/IT (P3-21, TRZNA-VRZELI §4 #21)', () => {
  // DE: zakonito identične vrednosti s SL — izposojenke, ki v nemščini pomenijo
  // natanko isto ('Telefon', 'Termin'; EN primerjava: guest.display.title) +
  // v1.314.0 staff ključi z enako vsebino (brand/PIN/HACCP/formati — isti seznam
  // kot SHARED_WITH_SL v EN delu + resv/web izposojenke)
  const DE_SHARED_WITH_SL = new Set([
    'resv.public.phone', 'web.store.phone', 'resv.public.when',
    'guest.display.title',
    'common.app', 'login.pin', 'login.footer', 'tabs.haccp',
    'dash.paidTodayInfo', 'dash.noGuestData', 'dash.footer', 'dash.itemsCount',
    // v1.314.1 val 2 (DE ima '{m} Min.' — zato brez tables.elapsedMin)
    'header.demoBadge', 'header.offline', 'header.online',
    'menu.catCount', 'menu.stationBar', 'orders.moreItems',
    'tables.guestsShort', 'tables.seats',
    // v1.314.2 val 3 (DE ima 'T{n}' za checkShort, 'P{n}' za seatShort)
    'payment.checkShort', 'payment.eor', 'payment.pointsOf',
    'wl.leftCount', 'wl.partyN',
    // v1.314.3 val 4 (kds): DE==SL za formate/kratice + 'Artikel'
    'kds.staleCount', 'kds.guestsShort', 'kds.cfg.inUse',
    'kds.stats.thMin', 'kds.stats.thMax', 'kds.stats.thItem',
    // v1.314.5 val 6 (proc): DE==SL za 'Kontakt'/'Artikel' + formati
    'proc.contact', 'proc.article', 'proc.linesCount', 'proc.receiptMany', 'proc.iban',
    // v1.314.6 val 7 (payr): DE==SL za izposojenke + 'Datum'
    'payr.status', 'payr.day', 'payr.hash', 'payr.format',
    // v1.314.7 val 8 (crm): DE==SL za formate/znamke + 'Kanal'/'Segment'
    'crm.guests.visits', 'crm.guests.sms', 'crm.guests.whatsapp', 'crm.dup.count',
    'crm.campaigns.statsEligible', 'crm.campaigns.statsSent', 'crm.campaigns.statsFailed', 'crm.campaigns.statsUnsub',
    'crm.detail.eligible', 'crm.detail.sent', 'crm.detail.failed', 'crm.detail.unsub',
    'crm.toast.previewEligible', 'crm.toast.previewUnsub',
    'crm.toast.dispatchSent', 'crm.toast.dispatchFailed', 'crm.toast.dispatchSkipped',
    'crm.new.segment', 'crm.consent.channel', 'crm.new.channel',
    // v1.314.8 val 9 (resv): DE==SL za 'Telefon'
    'resv.sourcePhone',
    // v1.314.9 val 10 (trf): DE==SL za 'Status'
    'trf.status', 'trf.fromTo',
    // v1.314.10 val 11 (lcov): DE==SL za izposojenke + 'Datum'
    'lcov.csv', 'lcov.kpiLabor', 'lcov.kpiSph', 'lcov.colPct',
    'lcov.hoursRangeNight', 'lcov.hoursRangeMorning', 'lcov.hoursRangeAfternoon', 'lcov.hoursRangeEvening',
    'lcov.colDate', 'lcov.fcDate',
    // v1.314.11 val 12 (fc): DE==SL za 'CSV' + 'Artikel'
    'fc.csv', 'fc.th.item',
    // v1.314.12 val 13 (bat): DE==SL za 'Artikel' + 'Datum' + 'Dokument'
    'bat.colItem', 'bat.tr.date', 'bat.tr.doc',
    // v1.314.13 val 14 (gc): DE==SL za 'Saldo' (IT prek dedovanja iz DE seta)
    'gc.thSaldo',
    // v1.314.14 val 15 (haccp): IT==SL za 'Temperatura' (EN 'Temperature', DE 'Temperatur')
    'haccp.type.TEMPERATURE',
    // v1.314.15 val 16 (inv): DE==SL za 'Telefon' + 'EAN' + 'min' (EN 'Phone', IT 'Telefono')
    'inv.phone', 'inv.editEan', 'inv.minShort',
    // v1.314.16 val 17 (callv): IT==SL za '{n} min' (DE '{n} Min.' različen; EN v EN setu)
    'callv.card.age',
    // v1.314.17 val 18 (tc): DE==SL za ' ({pay})' (EN v EN setu)
    'tc.okClockOutPay',
    // v1.314.18 val 19 (hh): DE==SL za 'Handheld' + '{n} {w}' + 'EOR: {code}'
    'hh.title', 'hh.unfired', 'hh.orderBarReady', 'hh.eor',
    // v1.314.19 val 20 (ei): DE==SL za 'Status' ×2 (IT 'Stato')
    'ei.filter.status', 'ei.detail.status',
    // v1.314.20 val 21 (mig): DE==SL za nevtralno predlogo '{w}: {n}' (noun.* je lokaliziran)
    'mig.appliedToast',
    // v1.314.21 val 22 (lbl): DE==SL za 'Artikel' (EN 'Item', IT 'Articolo')
    'lbl.print.item',
    // v1.314.22 val 23 (emp): nevtralni PIN označevalnik in tN predloga s prevedenim samostalnikom
    'emp.bootPinPlaceholder', 'emp.permsCount',
    // v1.314.23 val 24 (haccpPlan): skupna tN predloga; samostalnik se lokalizira prek noun.*
    'haccpPlan.stepsCount',
    // v1.314.24 val 25 (dost): tN predloga ostane skupna; +386 je primer SI telefonske predpone.
    'dost.itemsCount', 'dost.phonePlaceholder',
    // v1.314.25 val 26 (disc): tN predloga ostane skupna; noun.uporaba.* lokalizira samostalnik.
    'disc.uses',
    // v1.314.29 (val 30, waste): skupna tN predloga; noun.zapis.* nosi prevod samostalnika.
    'waste.recordsCount',
  ])
  // IT: enako + 'saldo' (italijansko = slovensko) + elapsedMin ('{m} min' isto)
  // + seatShort ('S{n}' isto kot SL; DE ima 'P{n}')
  const IT_SHARED_WITH_SL = new Set([...DE_SHARED_WITH_SL, 'common.saldo', 'tables.elapsedMin', 'payment.seatShort',
    // v1.314.3 val 4: IT==SL tudi za '{m} min' / '{h} h'
    'kds.minutes', 'kds.staleHours',
    // v1.314.6 val 7 (payr): IT==SL za 'Tipi'
    'payr.byType',
    // v1.314.10 val 11 (lcov): IT==SL za 'Valuta: {list}'
    'lcov.footCurrencies',
  ])

  // Ključi predpon gostovskih površin v SL (isti seznam kot v EN testu + lbl/web)
  function guestSurfaceKeys(dict: Record<string, string>): string[] {
    return Object.keys(dict)
      .filter((k) => k.startsWith('guest.') || k.startsWith('pay.') || k.startsWith('resv.public.') || k.startsWith('lbl.public.') || k.startsWith('web.store.'))
      .sort()
  }

  test('pokritost: 100 % gostovskih predpon iz SL obstaja v DE in IT (centralna uveljavljava)', () => {
    expect(deGuestGaps()).toEqual([])
    expect(itGuestGaps()).toEqual([])
  })

  test('enak set gostovskih ključev kot EN (noben DE/IT-only ali SL-only ključ)', () => {
    const enKeys = guestSurfaceKeys(en)
    expect(guestSurfaceKeys(de)).toEqual(enKeys)
    expect(guestSurfaceKeys(it)).toEqual(enKeys)
    expect(enKeys.length).toBeGreaterThan(255) // korenitost: vseh 7 gostovskih strani
  })

  test('DE/IT vrednosti niso prazne (prevod brez vsebine = mešanica jezikov)', () => {
    for (const [name, dict] of [['de', de], ['it', it]] as const) {
      for (const [k, v] of Object.entries(dict)) {
        if (!v || v.trim() === '') throw new Error(`${name.toUpperCase()} slovar ima prazno vrednost: "${k}"`)
      }
    }
  })

  test('DE/IT vrednosti so resnično prevedene (niso SL besedila, razen dokumentiranih)', () => {
    for (const [name, dict, shared] of [['de', de, DE_SHARED_WITH_SL], ['it', it, IT_SHARED_WITH_SL]] as const) {
      for (const k of Object.keys(dict)) {
        if (shared.has(k)) continue
        if (dict[k] === sl[k]) throw new Error(`${name.toUpperCase()} vrednost identična SL (neprevedeno): "${k}"`)
      }
    }
  })

  test('zlati prevodi — QR meni / plačilo / statusi / kiosk (DE, uradna oblika Sie)', () => {
    expect(t('de', 'pay.title')).toBe('Rechnung bezahlen')
    expect(t('de', 'pay.totalDue')).toBe('Zu zahlen')
    expect(t('de', 'guest.status.preparing')).toBe('In Zubereitung')
    expect(t('de', 'guest.cart.submit')).toBe('Bestellung abschicken')
    expect(t('de', 'guest.display.enjoy')).toBe('Guten Appetit!')
    expect(t('de', 'guest.kiosk.yourNumber')).toBe('Ihre Bestellnummer:')
    expect(t('de', 'guest.common.vat')).toBe('MwSt.')
  })

  test('zlati prevodi — QR meni / plačilo / statusi / kiosk (IT, neformalni tu)', () => {
    expect(t('it', 'pay.title')).toBe('Pagamento del conto')
    expect(t('it', 'pay.totalDue')).toBe('Da pagare')
    expect(t('it', 'guest.status.preparing')).toBe('In preparazione')
    expect(t('it', 'guest.cart.submit')).toBe('Invia l\'ordine')
    expect(t('it', 'guest.display.enjoy')).toBe('Buon appetito!')
    expect(t('it', 'guest.kiosk.yourNumber')).toBe('Il tuo numero d\'ordine:')
    expect(t('it', 'guest.common.vat')).toBe('IVA')
  })

  test('interpolacija spremenljivk deluje v DE/IT', () => {
    expect(t('de', 'guest.menu.tableSelfOrder', { n: 5 })).toBe('Tisch 5 · Selbstbedienung')
    expect(t('de', 'guest.display.orderNo', { n: 12 })).toBe('Bestellung #12')
    expect(t('de', 'guest.feedback.starAria', { label: 'Essen', n: 4 })).toBe('Essen: 4 von 5')
    expect(t('it', 'guest.menu.tableSelfOrder', { n: 5 })).toBe('Tavolo 5 · ordinazione self-service')
    expect(t('it', 'guest.display.orderNo', { n: 12 })).toBe('Ordine #12')
    expect(t('it', 'guest.feedback.starAria', { label: 'Cibo', n: 4 })).toBe('Cibo: 4 su 5')
  })

  test('normalizacija jezika brskalnika: de-DE/de-AT → de, it-IT → it (P3-21)', () => {
    expect(normalizeLocale('de')).toBe('de')
    expect(normalizeLocale('de-DE')).toBe('de')
    expect(normalizeLocale('de-AT')).toBe('de')
    expect(normalizeLocale('de-CH')).toBe('de')
    expect(normalizeLocale('DE')).toBe('de')
    expect(normalizeLocale('it')).toBe('it')
    expect(normalizeLocale('it-IT')).toBe('it')
    expect(normalizeLocale('IT')).toBe('it')
    // obstoječe vedenje nespremenjeno
    expect(normalizeLocale('en-US')).toBe('en')
    expect(normalizeLocale('hr-HR')).toBe('hr')
    expect(normalizeLocale('sl-SI')).toBe('sl')
    expect(normalizeLocale('fr-FR')).toBe('sl') // nepoznan → privzeti
  })

  test('isLocale + htmlLangTag: DE/IT veljavna lokacija, gola BCP-47 oznaka', () => {
    expect(isLocale('de')).toBe(true)
    expect(isLocale('it')).toBe(true)
    expect(isLocale('fr')).toBe(false)
    expect(htmlLangTag('de')).toBe('de')
    expect(htmlLangTag('it')).toBe('it')
    expect(htmlLangTag('neznano')).toBe('sl-SI')
  })

  test('jezikovni ključi preklopnika: vsi PETI jeziki imajo imena v vseh petih slovarjih', () => {
    for (const l of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      for (const key of ['guest.lang.aria', 'guest.lang.sl', 'guest.lang.hr', 'guest.lang.en', 'guest.lang.de', 'guest.lang.it']) {
        expect(t(l, key)).toBeTruthy()
        expect(t(l, key)).not.toBe(key) // nikoli surov ključ
      }
    }
    expect(t('de', 'guest.lang.de')).toBe('Deutsch')
    expect(t('it', 'guest.lang.it')).toBe('Italiano')
    expect(t('sl', 'guest.lang.de')).toBe('Nemščina')
    expect(t('hr', 'guest.lang.de')).toBe('Njemački')
    expect(t('en', 'guest.lang.de')).toBe('German')
    expect(t('sl', 'guest.lang.it')).toBe('Italijanščina')
  })

  test('fallback veriga: nepreveden staff ključ v DE/IT vrne SL (delna pokritost je varna)', () => {
    // v1.314.x: prevedene skupine (val 1–32) — naslednja načrtovana skupina set.* ostaja na SL fallbacku.
    expect(de['set.company']).toBeUndefined()
    expect(it['set.company']).toBeUndefined()
    expect(t('de', 'set.company')).toBe(sl['set.company'])
    expect(t('it', 'set.company')).toBe(sl['set.company'])
    expect(t('de', 'tabs.overview')).toBe(sl['tabs.overview'] ?? t('sl', 'tabs.overview'))
    expect(t('it', 'tabs.overview')).toBe(sl['tabs.overview'] ?? t('sl', 'tabs.overview'))
  })
})


// ─── P1-5: preslikava javnih API napak (SL nizi → i18n) ───

describe('i18n staff — val 22 lbl.*', () => {
  test('vseh 60 staff ključev je prevedenih v EN/DE/IT z enakimi placeholderji', () => {
    const slKeys = Object.keys(sl)
      .filter((k) => k.startsWith('lbl.') && !k.startsWith('lbl.public.'))
      .sort()
    expect(slKeys).toHaveLength(60)
    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort()
    for (const dict of [en, de, it]) {
      const covered = Object.keys(dict).filter((k) => slKeys.includes(k)).sort()
      expect(covered).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })
})

describe('i18n staff — val 23 emp.*', () => {
  test('vseh 57 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((k) => k.startsWith('emp.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(57)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort()
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('emp prevodi se uporabljajo in placeholderji se interpolirajo', () => {
    expect(t('en', 'emp.bootstrapActive')).toBe('Temporary bootstrap access is active — the session expires after 2 hours.')
    expect(t('de', 'emp.bootstrapActive')).toBe('Der temporäre Bootstrap-Zugang ist aktiv — die Sitzung läuft nach 2 Stunden ab.')
    expect(t('it', 'emp.bootstrapActive')).toBe("L'accesso temporaneo di bootstrap è attivo — la sessione scade dopo 2 ore.")
    expect(t('en', 'emp.confirmPinReset', { name: 'Ada' })).toBe('Reset the PIN for Ada?')
    expect(t('de', 'emp.confirmPinReset', { name: 'Ada' })).toBe('PIN für Ada zurücksetzen?')
    expect(t('it', 'emp.confirmPinReset', { name: 'Ada' })).toBe('Reimpostare il PIN di Ada?')
  })
})

describe('i18n staff — val 24 haccpPlan.*', () => {
  test('vseh 53 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((k) => k.startsWith('haccpPlan.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(53)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort()
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('HACCP prevodi se uporabljajo; skupna tN predloga interpolira lokaliziran samostalnik', () => {
    expect(t('en', 'haccpPlan.title')).toBe('Inspection plans')
    expect(t('de', 'haccpPlan.title')).toBe('Kontrollpläne')
    expect(t('it', 'haccpPlan.title')).toBe('Piani di controllo')

    for (const dict of [en, de, it]) {
      expect(dict['haccpPlan.stepsCount']).toBe(sl['haccpPlan.stepsCount'])
    }
    expect(en['haccpPlan.rangeMin']).toBe(sl['haccpPlan.rangeMin'])
    expect(de['haccpPlan.rangeMin']).not.toBe(sl['haccpPlan.rangeMin'])
    expect(it['haccpPlan.rangeMin']).not.toBe(sl['haccpPlan.rangeMin'])
    const count = (locale: 'en' | 'de' | 'it') =>
      t(locale, 'haccpPlan.stepsCount', { n: 2, w: t(locale, nounKey('korak', 2)) })
    expect(count('en')).toBe('2 steps')
    expect(count('de')).toBe('2 Schritte')
    expect(count('it')).toBe('2 passi')
  })
})

describe('i18n staff — val 25 dost.*', () => {
  test('vseh 53 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((k) => k.startsWith('dost.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(53)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('prevodi dostave se uporabljajo; tN predloga uporabi lokaliziran samostalnik', () => {
    expect(t('en', 'dost.autoAccept.title')).toBe('Automatic order confirmation')
    expect(t('de', 'dost.autoAccept.title')).toBe('Automatische Bestellbestätigung')
    expect(t('it', 'dost.autoAccept.title')).toBe('Conferma automatica degli ordini')

    for (const dict of [en, de, it]) {
      expect(dict['dost.itemsCount']).toBe(sl['dost.itemsCount'])
      expect(dict['dost.phonePlaceholder']).toBe('+386 …')
    }
    expect(hr['dost.itemsCount']).toBe(sl['dost.itemsCount'])
    expect(hr['dost.phonePlaceholder']).toBe('+385 …')
    const itemCount = (locale: 'en' | 'de' | 'it') =>
      t(locale, 'dost.itemsCount', { n: 2, w: t(locale, nounKey('artikel', 2)) })
    expect(itemCount('en')).toBe('2 items')
    expect(itemCount('de')).toBe('2 Artikel')
    expect(itemCount('it')).toBe('2 articoli')

    expect(t('en', 'dost.assignDriverTitle', { n: 42 })).toBe('Assign driver — order #42')
    expect(t('de', 'dost.assignDriverTitle', { n: 42 })).toBe('Fahrer zuweisen — Bestellung #42')
    expect(t('it', 'dost.assignDriverTitle', { n: 42 })).toBe('Assegna autista — ordine #42')

    const integrationNotice = (locale: 'en' | 'de' | 'it') =>
      `${t(locale, 'dost.noIntegrationA')} glovo${t(locale, 'dost.or')} wolt ${t(locale, 'dost.noIntegrationB')}`
    expect(integrationNotice('en')).toBe('The Glovo/Wolt integration is not registered. In Settings → Integrations, add a provider entry for glovo or wolt and set apiSecret (webhook signature). Endpoints:')
    expect(integrationNotice('de')).toBe('Die Glovo/Wolt-Integration ist nicht registriert. Fügen Sie unter Einstellungen → Integrationen einen Eintrag für den Anbieter glovo oder wolt hinzu und konfigurieren Sie apiSecret (Webhook-Signatur). Endpunkte:')
    expect(integrationNotice('it')).toBe("L'integrazione Glovo/Wolt non è registrata. In Impostazioni → Integrazioni, aggiungi una voce per il provider glovo o wolt e imposta apiSecret (firma webhook). Endpoint:")

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('dost.'))) {
        const vars: Record<string, string> = {}
        for (const name of [...dict[key].matchAll(/\{([^}]+)\}/g)].map((match) => match[1])) {
          vars[name] = `<${name}>`
        }
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 26 disc.*', () => {
  test('vseh 52 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('disc.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(52)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('popusti uporabljajo prevedena besedila; skupna tN predloga in interpolacije delujejo v petih jezikih', () => {
    expect(t('en', 'disc.kpiActive')).toBe('Active discounts')
    expect(t('de', 'disc.kpiActive')).toBe('Aktive Rabatte')
    expect(t('it', 'disc.kpiActive')).toBe('Sconti attivi')
    expect(t('en', 'disc.day1')).toBe('Mon')
    expect(t('de', 'disc.day1')).toBe('Mo')
    expect(t('it', 'disc.day1')).toBe('Lun')

    for (const dict of [en, de, it, hr]) expect(dict['disc.uses']).toBe(sl['disc.uses'])
    const limitedUses = (locale: 'en' | 'de' | 'it') =>
      t(locale, 'disc.uses', { w: t(locale, nounKey('uporaba', 3)), n: 3, m: 10 })
    expect(limitedUses('en')).toBe('uses 3/10')
    expect(limitedUses('de')).toBe('Verwendungen 3/10')
    expect(limitedUses('it')).toBe('usi 3/10')

    const unlimitedUses = (locale: 'en' | 'de' | 'it') =>
      t(locale, 'disc.unlimited', { w: t(locale, nounKey('uporaba', 1)), n: 1 })
    expect(unlimitedUses('en')).toBe('use: 1 (unlimited)')
    expect(unlimitedUses('de')).toBe('Verwendung: 1 (unbegrenzt)')
    expect(unlimitedUses('it')).toBe('uso: 1 (illimitato)')

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('disc.'))) {
        const vars: Record<string, string> = {}
        for (const match of dict[key].matchAll(/\{([^}]+)\}/g)) vars[match[1]] = `<${match[1]}>`
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 27 cmv.*', () => {
  test('vseh 51 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('cmv.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(51)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('prevodi blagajniških premikov se uporabljajo; števec storniranj in vse interpolacije delujejo v petih jezikih', () => {
    expect(t('en', 'cmv.title')).toBe('Cash drawer movements')
    expect(t('de', 'cmv.title')).toBe('Kassenbewegungen')
    expect(t('it', 'cmv.title')).toBe('Movimenti di cassa')
    expect(t('en', 'cmv.type.supplier_payment')).toBe('Supplier payment')
    expect(t('de', 'cmv.type.supplier_payment')).toBe('Lieferantenzahlung')
    expect(t('it', 'cmv.type.supplier_payment')).toBe('Pagamento al fornitore')

    const reversalCount = (locale: 'en' | 'de' | 'it') =>
      t(locale, 'cmv.voidedCount', { n: 2, w: t(locale, nounKey('razveljavitvenPremik', 2)) })
    expect(reversalCount('en')).toBe('2 reversed movements (reversal entries visible)')
    expect(reversalCount('de')).toBe('2 stornierte Bewegungen (Gegenbuchungen sichtbar)')
    expect(reversalCount('it')).toBe('2 movimenti stornati (storni visibili)')
    expect(t('en', 'cmv.thresholdNote', { amount: '€5.00' })).toBe(
      'Variance threshold: €5.00 — above this threshold, a reason and manager approval are required.',
    )

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('cmv.'))) {
        const vars: Record<string, string> = {}
        for (const match of dict[key].matchAll(/\{([^}]+)\}/g)) vars[match[1]] = `<${match[1]}>`
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 28 acct.*', () => {
  test('vseh 50 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('acct.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(50)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('računovodski izvoz in X/Z poročilo uporabljata prevode; tabela in vse interpolacije delujejo v petih jezikih', () => {
    expect(t('en', 'acct.title')).toBe('Accounting export')
    expect(t('de', 'acct.title')).toBe('Buchhaltungsexport')
    expect(t('it', 'acct.title')).toBe('Esportazione contabile')
    expect(t('en', 'acct.xzGross')).toBe('Gross sales (incl. VAT)')
    expect(t('de', 'acct.xzGross')).toBe('Bruttoumsatz (inkl. MwSt.)')
    expect(t('it', 'acct.xzGross')).toBe('Vendite lorde (IVA inclusa)')
    expect(t('en', 'acct.xzOpenTable', { n: 7 })).toBe('Table 7')
    expect(t('de', 'acct.xzOpenTable', { n: 7 })).toBe('Tisch 7')
    expect(t('it', 'acct.xzOpenTable', { n: 7 })).toBe('Tavolo 7')

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('acct.'))) {
        const vars: Record<string, string> = {}
        for (const match of dict[key].matchAll(/\{([^}]+)\}/g)) vars[match[1]] = `<${match[1]}>`
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 29 tips.*', () => {
  test('vseh 42 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const staffKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('tips.')).sort()
    const slKeys = staffKeys(sl)
    expect(slKeys).toHaveLength(42)
    expect(staffKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(staffKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('napitninski bazen uporablja prevode; samostalnik za število točk in vse interpolacije delujejo v petih jezikih', () => {
    expect(t('en', 'tips.title')).toBe('Daily tip pool')
    expect(t('de', 'tips.title')).toBe('Trinkgelder — Tagespool')
    expect(t('it', 'tips.title')).toBe('Mance — fondo giornaliero')
    expect(t('en', 'tips.basisPoints')).toBe('By points (by role)')
    expect(t('de', 'tips.basisPoints')).toBe('Nach Punkten (je Rolle)')
    expect(t('it', 'tips.basisPoints')).toBe('In base ai punti (per ruolo)')

    const pointsSum = (locale: 'sl' | 'hr' | 'en' | 'de' | 'it') =>
      t(locale, 'tips.pointsSum', { n: 5, w: t(locale, nounKey('tocka', 5)) })
    expect(pointsSum('sl')).toBe('Skupaj: 5 točk')
    expect(pointsSum('hr')).toBe('Ukupno: 5 bodova')
    expect(pointsSum('en')).toBe('Total: 5 points')
    expect(pointsSum('de')).toBe('Gesamt: 5 Punkte')
    expect(pointsSum('it')).toBe('Totale: 5 punti')

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('tips.'))) {
        const vars: Record<string, string> = {}
        for (const match of dict[key].matchAll(/\{([^}]+)\}/g)) vars[match[1]] = `<${match[1]}>`
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 30 waste.*', () => {
  test('vseh 45 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const wasteKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('waste.')).sort()
    const slKeys = wasteKeys(sl)
    expect(slKeys).toHaveLength(45)
    expect(wasteKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(wasteKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('zapisovanje odpada uporablja prevode; štetje in vse interpolacije delujejo v petih jezikih', () => {
    expect(t('en', 'waste.title')).toBe('Waste records')
    expect(t('de', 'waste.title')).toBe('Warenverlustprotokoll')
    expect(t('it', 'waste.title')).toBe('Registro degli scarti')
    expect(t('en', 'waste.rHlajenje')).toBe('Cold-chain failure')
    expect(t('de', 'waste.rHlajenje')).toBe('Kühlkettenausfall')
    expect(t('it', 'waste.rHlajenje')).toBe('Interruzione della catena del freddo')

    const recordsCount = (locale: 'sl' | 'hr' | 'en' | 'de' | 'it') =>
      t(locale, 'waste.recordsCount', { n: 2, w: t(locale, nounKey('zapis', 2)) })
    expect(recordsCount('sl')).toBe('2 zapisa')
    expect(recordsCount('hr')).toBe('2 zapisa')
    expect(recordsCount('en')).toBe('2 records')
    expect(recordsCount('de')).toBe('2 Einträge')
    expect(recordsCount('it')).toBe('2 registri')

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('waste.'))) {
        const vars: Record<string, string> = {}
        for (const match of dict[key].matchAll(/\{([^}]+)\}/g)) vars[match[1]] = `<${match[1]}>`
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 31 oh.*', () => {
  test('vseh 40 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const openingHoursKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('oh.')).sort()
    const slKeys = openingHoursKeys(sl)
    expect(slKeys).toHaveLength(40)
    expect(openingHoursKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(openingHoursKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
      }
    }
  })

  test('tedenski urnik in prazniki uporabljajo prevode; lokalizirane množine in interpolacije delujejo v petih jezikih', () => {
    expect(t('en', 'oh.weekTitle')).toBe('Weekly schedule')
    expect(t('de', 'oh.weekTitle')).toBe('Wöchentlicher Zeitplan')
    expect(t('it', 'oh.weekTitle')).toBe('Orario settimanale')
    expect(t('en', 'oh.day0')).toBe('Sunday')
    expect(t('de', 'oh.day0')).toBe('Sonntag')
    expect(t('it', 'oh.day0')).toBe('Domenica')
    expect(t('en', 'oh.holidaysBtn', { year: 2027 })).toBe('Slovenian holidays 2027')
    expect(t('de', 'oh.holidaysBtn', { year: 2027 })).toBe('Slowenische Feiertage 2027')
    expect(t('it', 'oh.holidaysBtn', { year: 2027 })).toBe('Festività slovene 2027')

    const holidayPrompt = (locale: 'sl' | 'hr' | 'en' | 'de' | 'it') =>
      t(locale, 'oh.confirmHolidays', { n: 5, w: t(locale, nounKey('praznikSL', 5)), year: 2027 })
    expect(holidayPrompt('sl')).toBe('Dodam 5 slovenskih praznikov za 2027 (zaprti dnevi)? Obstoječi datumi se preskočijo.')
    expect(holidayPrompt('hr')).toBe('Dodam 5 slovenskih praznika za 2027 (zatvoreni dani)? Postojeći datumi se preskoče.')
    expect(holidayPrompt('en')).toBe('Add 5 Slovenian holidays for 2027 (closed days)? Existing dates will be skipped.')
    expect(holidayPrompt('de')).toBe('Fügen Sie 5 slowenische Feiertage für 2027 hinzu (geschlossene Tage)? Bereits vorhandene Daten werden übersprungen.')
    expect(holidayPrompt('it')).toBe('Aggiungere 5 feste slovene per il 2027 (giorni di chiusura)? Le date già presenti verranno ignorate.')

    const localeDictionaries = { sl, hr, en, de, it }
    for (const locale of ['sl', 'hr', 'en', 'de', 'it'] as const) {
      const dict = localeDictionaries[locale]
      for (const key of Object.keys(dict).filter((candidate) => candidate.startsWith('oh.'))) {
        const vars: Record<string, string> = {}
        for (const match of dict[key].matchAll(/\{([^}]+)\}/g)) vars[match[1]] = `<${match[1]}>`
        if (Object.keys(vars).length === 0) continue
        const expected = dict[key].replace(/\{([^}]+)\}/g, (_match, name: string) => vars[name])
        expect(t(locale, key, vars)).toBe(expected)
      }
    }
  })
})

describe('i18n staff — val 32 settings.*', () => {
  test('vseh 8 ključev je prevedenih v EN/DE/IT z enakimi placeholderji; SL/HR ostaneta paritetna', () => {
    const settingsKeys = (dict: Record<string, string>) => Object.keys(dict).filter((key) => key.startsWith('settings.')).sort()
    const slKeys = settingsKeys(sl)
    expect(slKeys).toHaveLength(8)
    expect(settingsKeys(hr)).toEqual(slKeys)

    const placeholderNames = (value: string) => [...value.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
    for (const key of slKeys) {
      expect(placeholderNames(hr[key])).toEqual(placeholderNames(sl[key]))
    }
    for (const dict of [en, de, it]) {
      expect(settingsKeys(dict)).toEqual(slKeys)
      for (const key of slKeys) {
        expect(placeholderNames(dict[key])).toEqual(placeholderNames(sl[key]))
        expect(dict[key]).not.toBe(sl[key])
      }
    }
  })

  test('nastavitveni razdelki uporabljajo kakovostne prevode v EN/DE/IT', () => {
    const expected = {
      en: {
        'settings.jumpAria': 'Quick links to settings sections',
        'settings.secGeneral': 'General settings',
        'settings.secOps': 'Operations and stations',
        'settings.secSecurity': 'Security and access',
        'settings.secNotifications': 'Notifications and promotions',
        'settings.secDevices': 'Devices and integrations',
        'settings.secLogs': 'Audit and error logs',
        'settings.secSystem': 'System',
      },
      de: {
        'settings.jumpAria': 'Schnellzugriff auf die Einstellungsbereiche',
        'settings.secGeneral': 'Allgemeine Einstellungen',
        'settings.secOps': 'Betrieb und Stationen',
        'settings.secSecurity': 'Sicherheit und Zugriff',
        'settings.secNotifications': 'Benachrichtigungen und Werbeaktionen',
        'settings.secDevices': 'Geräte und Integrationen',
        'settings.secLogs': 'Audit- und Fehlerprotokolle',
        'settings.secSystem': 'System',
      },
      it: {
        'settings.jumpAria': 'Collegamenti rapidi alle sezioni delle impostazioni',
        'settings.secGeneral': 'Impostazioni generali',
        'settings.secOps': 'Operatività e postazioni',
        'settings.secSecurity': 'Sicurezza e accesso',
        'settings.secNotifications': 'Notifiche e promozioni',
        'settings.secDevices': 'Dispositivi e integrazioni',
        'settings.secLogs': 'Log di audit ed errori',
        'settings.secSystem': 'Sistema',
      },
    } as const
    for (const locale of ['en', 'de', 'it'] as const) {
      for (const [key, value] of Object.entries(expected[locale])) {
        expect(t(locale, key)).toBe(value)
      }
    }
  })
})

describe('i18n gostov — javne API napake prevedene (P1-5)', () => {
  // SL nizi fail() iz vseh javnih rut (→ rg fail\( v src/app/api/public)
  const KNOWN = [
    'QR koda ni veljavna ali je naročanje po QR izklopljeno.',
    'QR koda ni veljavna.',
    'Neveljaven ali izklopljen QR token.',
    'Manjka QR token ali identiteta naprave.',
    'Kiosk naprava ni registrirana.',
    'Kiosk ni povezan z lokacijo.',
    'Naročila ni bilo mogoče varno oddati. Poskusi znova.',
    'Manjkajo podatki.',
    'Manjka idempotency ključ (clientOperationId).',
    'Manjkata qr in orderNumber.',
    'Miza s to številko ne obstaja na lokaciji.',
    'Naročilo s to številko ne obstaja na tej mizi.',
    'Neveljavno telo zahteve.',
    'Ocena je obvezna (1–5).',
    'Preveč naročil naenkrat. Počakaj trenutek.',
    'Preveč poskusov plačila. Počakajte trenutek.',
    'Preveč zahtev. Počakajte trenutek.',
    'Preveč zahtevkov.',
    'Preveč zahtevkov. Poskusi čez minuto.',
    'Plačilne povezave trenutno niso aktivne — poskusite kmalu znova.',
    'Plačilo še ni potrjeno.',
    'Potrditev seje ni na voljo.',
    'Povezava je potekla. Prosimo, zaprosite osebje za novo.',
    'Povezava je preklicana.',
    'Povezava ne obstaja.',
    'Naročilo je že plačano drugje.',
    'Račun je že plačan.',
    'Računa ni mogoče izračunati.',
    'Seja ni bila ustvarjena.',
    'Znesek seje se ne ujema s povezavo.',
    'Napitnina je izven dovoljenega obsega (0 do zneska računa).',
    // Issue #3 §B (P2): Stripe verify fail-closed 502
    'Preverjanje plačila trenutno ni dosegljivo. Poskusite znova.',
    // P1 #8 (v1.190.0): spletni portal za naročila (/api/public/web-portal)
    'Spletna povezava ni veljavna ali je portal izklopljen.',
    'Neznan način prevzema (pickup ali delivery).',
    'Prevzem osebno trenutno ni na voljo.',
    'Dostava trenutno ni na voljo.',
    'Restavracija je trenutno zaprta — spletna naročila sprejemamo med odprtim.',
    'Košarica je pod minimalnim zneskom spletnega naročila.',
    'Manjka ime za prevzem.',
    'Manjka telefonska številka.',
    'Manjka naslov za dostavo.',
    'Manjkajo parametri token, n in k.',
    'Naročilo s temi podatki ni najdeno.',
  ]

  test('vsak znan SL niz javnega API-ja ima preslikavo v i18n ključ', () => {
    for (const msg of KNOWN) {
      const key = guestApiErrorKey(msg)
      if (!key) throw new Error(`API niz brez preslikave: "${msg}"`)
    }
    expect(KNOWN.length).toBeGreaterThanOrEqual(31)
  })

  test('preslikovani ključi resnično obstajajo v VSEH petih slovarjih (SL/HR/EN/DE/IT)', () => {
    for (const msg of KNOWN) {
      const key = guestApiErrorKey(msg)!
      expect(sl[key]).toBeTruthy()
      expect(hr[key]).toBeTruthy()
      expect(en[key]).toBeTruthy()
      expect(de[key]).toBeTruthy() // P3-21
      expect(it[key]).toBeTruthy() // P3-21
    }
  })

  test('nepoznan niz → null (surovi prikaz, nikoli ne strmoglavi)', () => {
    expect(guestApiErrorKey('Nepričakovana interna napaka')).toBeNull()
    expect(guestApiErrorKey('')).toBeNull()
    expect(guestApiErrorKey('   ')).toBeNull()
  })

  test('guestApiErrorText: znan niz → EN prevod; neznan → surov; manjka → fallback', () => {
    const en = (key: string) => t('en', key)
    expect(guestApiErrorText(en, 'QR koda ni veljavna ali je naročanje po QR izklopljeno.', 'guest.menu.unavailable'))
      .toBe('QR code is not valid or self-ordering is disabled.')
    expect(guestApiErrorText(en, 'Plačilne povezave trenutno niso aktivne — poskusite kmalu znova.', 'pay.errorRetry'))
      .toBe('Payment links are currently unavailable — please try again soon.')
    expect(guestApiErrorText(en, 'Nepoznana napaka', 'guest.menu.unavailable')).toBe('Nepoznana napaka')
    expect(guestApiErrorText(en, undefined, 'guest.menu.unavailable')).toBe('Menu is not available.')
    expect(guestApiErrorText(en, null, 'guest.menu.unavailable')).toBe('Menu is not available.')
  })

  test('regresija: gostovske strani uporabljajo guestApiErrorText/useGuestApiError (ne surovega data.error)', () => {
    const { readFileSync } = require('node:fs')
    for (const file of [
      'src/app/m/[token]/page.tsx',
      'src/app/pay/[token]/page.tsx',
      'src/app/kiosk/page.tsx',
      'src/app/display/page.tsx',
    ]) {
      const src = readFileSync(file, 'utf-8')
      // v1.87.1 (issue #2 §C): strani uporabljajo useGuestApiError() — hook, ki
      // internally kliče guestApiErrorText ob vsakem izrisu (močnejša pogodba:
      // besedilo se izračuna s trenutnim jezikom, ne zamrznjeni prevod)
      expect(src.includes('useGuestApiError') || src.includes('guestApiErrorText')).toBe(true)
      // stari vzorec surovega prikaza ne sme več obstajati
      if (/data\.error \|\|/.test(src)) throw new Error(`surovi data.error prikaz ostaja: ${file}`)
    }
  })
})
