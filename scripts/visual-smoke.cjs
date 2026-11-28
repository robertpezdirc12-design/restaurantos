#!/usr/bin/env node
/**
 * Vizualni smoke (2026-11-28) — zajem ključnih zaslonov proti lokalnemu
 * produkcijskemu strežniku (standalone na127.0.0.1:3000).
 *
 * Kaj meri (in kaj ne):
 *  - vsak zaslon se OBVEZNO naloži in izriše dovolj velik PNG (≥3000 bajti;
 *    prazna/končno-nedoločena stran pade pod pragom — napaka rendera),
 *  - neizrešeni React izjemi (pageerror) padec — to je regresija, ki je
 *    HTTP statusi iz web-smoke ne vidijo.
 *
 * Seznam poti je NAMENOMA brez DB (sandbox/CI nimata baze): javne strani,
 * napake neobstoječih tokenov (tiho preveden error UI) in statika.
 * `/dashboard` brez seje preusmeri na prijavo — zajamemo prijavo ( signal,
 * da preusmeritev deluje) in ne dvojnika.
 *
 * Odvisnost: playwright (nameščen v workflowu prek npm --no-save).
 * Zažene se IZ VEJINE korenine (require('playwright') → node_modules).
 */
const path = require('path')
const fs = require('fs')

const BASE = process.env.VISUAL_SMOKE_BASE || 'http://127.0.0.1:3000'
// IME BREZ PIKE: upload-artifact@v4 privzeto izključuje skrite (dot) poti —
// `.visual-shots/` bi bil tiho izpuščen (warn +0 artefaktov, kar se je
// zgodilo v prvem teku 46184335120).
const OUT = path.join(__dirname, '..', 'visual-shots')
const MIN_BYTES = 3000

const ROUTES = [
  { file: '01-prijava.png', url: '/' },
  { file: '02-namestitev.png', url: '/setup' },
  { file: '03-kiosk.png', url: '/kiosk' },
  { file: '04-display.png', url: '/display' },
  { file: '05-placilo-napaka.png', url: '/pay/tok-kine-obstaja-123' },
  { file: '06-gost-napaka.png', url: '/m/tok-kine-obstaja-123' },
  { file: '07-rezervacije-napaka.png', url: '/r/tok-kine-obstaja-123' },
  { file: '08-portal-napaka.png', url: '/s/tok-kine-obstaja-123' },
  { file: '09-etiketa-napaka.png', url: '/label/tok-kine-obstaja-123' },
]

async function main() {
  let chromium
  try {
    ;({ chromium } = require('playwright'))
  } catch {
    try {
      // lokalni/rezervni način: playwright-core + VISUAL_CHROMIUM_PATH
      ;({ chromium } = require('playwright-core'))
    } catch {
      console.error('PLAYWRIGHT_MANJKA — namesti prek npm i --no-save playwright')
      process.exit(1)
    }
  }
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })

  const browser = await chromium.launch({
    headless: true,
    ...(process.env.VISUAL_CHROMIUM_PATH ? { executablePath: process.env.VISUAL_CHROMIUM_PATH } : {}),
  })
  const problems = []
  for (const route of ROUTES) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)))
    try {
      await page.goto(BASE + route.url, { waitUntil: 'load', timeout: 45000 })
      await page.waitForTimeout(1500)
      const file = path.join(OUT, route.file)
      await page.screenshot({ path: file, fullPage: true })
      const size = fs.statSync(file).size
      if (size < MIN_BYTES) {
        problems.push(`${route.file} — PREMAJHEN PNG: ${size} B < ${MIN_BYTES} B (prazna/nedoločena stran)`)
      } else {
        console.log(`OK ${route.file} — ${size} B`)
      }
      if (pageErrors.length > 0) {
        problems.push(`${route.file} — PAGEERROR: ${pageErrors.join(' | ')}`)
      }
    } catch (e) {
      problems.push(`${route.file} — ${route.url} ni bilo mogoče naložiti: ${String(e.message).split('\n')[0]}`)
    } finally {
      await page.close()
    }
  }
  await browser.close()

  if (problems.length > 0) {
    console.error('\nVISUAL SMOKE RDEČ:')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`\nVISUAL SMOKE OK — ${ROUTES.length} zaslonov, vsi ≥${MIN_BYTES} B, brez pageerror`)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})