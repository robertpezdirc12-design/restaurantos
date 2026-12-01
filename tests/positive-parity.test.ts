import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_VERSION } from '@/lib/version'

/**
 * POSITIVE-PARITY — val v1.311.0
 *
 * Val »kaj nam manjka vse« (iz primerjave s Pro-Positive) uveljavlja:
 * 1. verzijo1.311.0 (vsak nov ključ mora iti v verzioniranem valu),
 * 2.15-s luč naročil (LAMP_MS),
 * 3. OCR dobavnice (tesseract.js),
 * 4. jezikovni preklop SL|HR|EN|DE|IT,
 * 5. javno demo stran /demo (brez tokenov v brskalniku).
 *
 * Pin prepreči regresijo: če kdo od teh stolpov pade ali se skriti
 * vrne v demo stran, test pade pred CI-jem.
 */

const root = join(import.meta.dir, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf-8')

describe('val1.314.25 — verzija', () => {
  test('APP_VERSION je1.314.25', () => {
    expect(APP_VERSION).toBe('1.314.25')
  })
})

describe('15-s luč', () => {
  const src = read('src/components/tabs/backoffice-tab.tsx')

  test('LAMP_MS je izvozen in15000 ms', () => {
    expect(src).toMatch(/export const LAMP_MS = 15000/)
  })

  test('luč ima badge (delivery-lamp) in prstan na kartici PENDING', () => {
    expect(src).toContain('data-region="delivery-lamp"')
    expect(src).toContain('lampStale')
    expect(src).toContain("delivery?.status === 'PENDING'")
  })
})

describe('OCR dobavnice', () => {
  const src = read('src/components/tabs/nabava-tab.tsx')
  const pkg = JSON.parse(read('package.json'))

  test('package.json vsebuje tesseract.js', () => {
    expect(pkg.dependencies['tesseract.js']).toMatch(/^\^7\./)
  })

  test('nabava kliče dinamični import tesseract.js z jeziki eng+slv', () => {
    expect(src).toContain("import('tesseract.js')")
    expect(src).toContain("createWorker('eng+slv')")
    expect(src).toContain('ocrScan')
  })

  test('OCR polni doc št. in količine, submitReceive ostaja edina potrditev', () => {
    expect(src).toContain('setRecvDoc(')
    expect(src).toContain('updateRecvLine(')
    // gumb prek datoteknega vnosa kliče ocrScan (ročni vnos pa ostaja obvezen pred oddajo)
    expect(src).toContain('const ocrScan = async (file: File)')
    expect(src).toContain('void ocrScan(f)')
    expect(src).toContain('submitReceive')
  })

  test('ključi proc.ocr* obstajajo v sl in hr', () => {
    const sl = read('src/lib/i18n/sl.ts')
    const hr = read('src/lib/i18n/hr.ts')
    for (const k of ['ocrBtn', 'ocrBusy', 'ocrNoText', 'ocrDoc', 'ocrQtyOnly', 'ocrNoDoc', 'ocrFail']) {
      expect(sl).toContain(`'proc.${k}'`)
      expect(hr).toContain(`'proc.${k}'`)
    }
  })
})

describe('jezikovni preklop5 jezikov', () => {
  const toggle = read('src/components/i18n.tsx')

  test('LanguageToggle izrisuje vseh5 jezikov iz LOCALES', () => {
    expect(toggle).toContain('LOCALES.map')
    const i18nIndex = read('src/lib/i18n/index.ts')
    expect(i18nIndex).toContain("['sl', 'hr', 'en', 'de', 'it']")
  })

  test('lang.* ključi za EN/DE/IT obstajajo v sl in hr', () => {
    const sl = read('src/lib/i18n/sl.ts')
    const hr = read('src/lib/i18n/hr.ts')
    for (const k of ['lang.en', 'lang.de', 'lang.it']) {
      expect(sl).toContain(`'${k}'`)
      expect(hr).toContain(`'${k}'`)
    }
  })
})

describe('javna demo stran /demo', () => {
  const page = read('src/app/demo/page.tsx')
  const route = read('src/app/api/auth/demo-login/route.ts')

  test('stran uporablja I18nProvider in prevajanje', () => {
    expect(page).toContain('I18nProvider')
    expect(page).toContain("t('guest.demo.title')")
    expect(page).toContain("t('guest.demo.cta')")
  })

  test('stran NE shranjuje žetona — piše samo ro_demo/ro_user, žetone odstranjuje', () => {
    expect(page).toContain("localStorage.setItem('ro_demo'")
    expect(page).toContain("localStorage.setItem('ro_user'")
    expect(page).not.toContain("setItem('ro_bootstrap'")
    expect(page).not.toContain("setItem('ro_token'")
    // čiščenje morebitnih starih ključev (Issue #90)
    expect(page).toContain("removeItem('ro_bootstrap'")
    expect(page).toContain("removeItem('ro_token'")
    expect(page).not.toContain('sessionVersion')
  })

  test('vstop gre prek demo-login vrata + httpOnly piškotka in nato na dashboard', () => {
    // stran piše samo prikazne ključe; žeton potuje kot httpOnly cookie (Issue #90)
    expect(page).toContain("fetch('/api/auth/demo-login', { method: 'POST'")
    expect(page).toContain("router.push('/dashboard')")
    expect(route).toContain('demoGate()')
    expect(route).toContain('setSessionCookie(demoRes')
    expect(route).not.toContain("localStorage")
  })

  test('guest.demo.* ključi obstajajo v vseh5 slovarjih', () => {
    const keys = ['title', 'sub', 'cta', 'note', 'closed', 'disclaimer', 'f1t', 'f1b', 'f2t', 'f2b', 'f3t', 'f3b']
    for (const loc of ['sl', 'hr', 'en', 'de', 'it']) {
      const dict = read(`src/lib/i18n/${loc}.ts`)
      for (const k of keys) expect(dict, `${loc} manjka guest.demo.${k}`).toContain(`'guest.demo.${k}'`)
    }
  })

  test('dost.lamp ključ obstaja v sl in hr (luč)', () => {
    expect(read('src/lib/i18n/sl.ts')).toContain("'dost.lamp'")
    expect(read('src/lib/i18n/hr.ts')).toContain("'dost.lamp'")
  })
})
