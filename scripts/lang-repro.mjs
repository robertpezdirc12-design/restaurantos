// Repro: jezikovni preklopec na več straneh — klikni in preveri spremembo.
import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://localhost:3000'
const PAGES = [
  { path: '/', name: 'prijava (staff SL|HR)', toggle: 'group' },
  { path: '/demo', name: 'demo (staff)', toggle: 'group' },
  { path: '/kiosk', name: 'kiosk (guest5)', toggle: 'group' },
  { path: '/tablica', name: 'tablica (staff)', toggle: 'group' },
]

const browser = await chromium.launch()
const page = await browser.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)) })

for (const p of PAGES) {
  errors.length = 0
  await page.goto(BASE + p.path, { waitUntil: 'networkidle', timeout: 30000 }).catch((e) => {
    console.log(`\n== ${p.name}: GOTO FAIL ${e.message.slice(0, 100)}`)
  })
  await page.waitForTimeout(800)

  // Najdi gumb preklopca (SL/HR/EN/DE/IT znotraj role=group)
  const groups = await page.locator('[role="group"]').count()
  const langBefore = await page.evaluate(() => document.documentElement.lang)
  // Zberi gumba v vseh group-ih
  const buttons = await page.locator('[role="group"] button').allInnerTexts()
  const bodyBefore = (await page.locator('body').innerText()).slice(0, 120).replace(/\n/g, ' | ')

  // Klikni HR (če ni, DE, če ni, EN)
  let target = ['hr', 'de', 'en'].find((l) => buttons.some((b) => b.trim().toUpperCase() === l.toUpperCase()))
  let clicked = null
  if (target) {
    clicked = await page.locator(`[role="group"] button:text-is("${target.toUpperCase()}")`).first()
    const n = await clicked.count()
    if (n > 0) {
      await clicked.click().catch((e) => console.log('  click fail:', e.message.slice(0, 80)))
      await page.waitForTimeout(600)
    } else target = null
  }

  const langAfter = await page.evaluate(() => document.documentElement.lang)
  const bodyAfter = (await page.locator('body').innerText()).slice(0, 120).replace(/\n/g, ' | ')
  const stored = await page.evaluate(() => localStorage.getItem('restaurantos.locale'))
  const activePressed = await page.locator('[role="group"] button[aria-pressed="true"]').allInnerTexts()

  console.log(`\n== ${p.name} [${p.path}]`)
  console.log(`  groups=${groups} buttons=[${buttons.map((b) => b.trim()).join(',')}]`)
  console.log(`  klik: ${target || 'NI CILJA'} | lang ${langBefore}→${langAfter} | stored=${stored} | pressed=[${activePressed.join(',')}]`)
  console.log(`  besedilo spremenjeno: ${bodyBefore !== bodyAfter ? 'DA' : 'NE'}`)
  if (bodyBefore === bodyAfter) console.log(`  body: "${bodyBefore}"`)
  if (errors.length) console.log(`  ERRORS: ${errors.slice(0, 3).join(' || ')}`)
}

await browser.close()
