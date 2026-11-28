import { describe, test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * v1.310.0 — popravek service worker fetch handlerja (opazljivo na produkciji
 * restaurantos-theta.vercel.app):
 *
 *   The FetchEvent for "…" resulted in a network error response: the promise
 *   was rejected. / Uncaught (in promise) TypeError: Failed to fetch at sw.js:15
 *
 * Vzrok: `e.respondWith(fetch(e.request))` brez catch-a — FetchEvent sme dobiti
 * SAMO Response; zavrnjena obljuba (offline, prekinitev, prekinjena navigacija
 * = AbortError) je konzolna napaka in net-error stran namesto kontroliranega
 * odziva.
 *
 * Pogodba (pin-i, da se regresija ne vrne tiho):
 *  A. fetch se UJAME (catch) — brez golega respondWith(fetch…);
 *  B. AbortError → Response.error() (kontrolirana omrežna napaka);
 *  C. navigacija + padec omrežja → mini offline HTML503 (no-store, brez
 *     zunanjih virov — deluje offline) IN brez kanoničnega imena (v1801
 *     pinira natanko2× v push handlerju);
 *  D. ostalo (API/asset) → prazen503;
 *  E. strategija ostaja network-only PASSTHROUGH — brez predpomnilnika
 *     (OPS-2 lekcija: stale Next.js chunk-i = error boundary).
 */

const SW = readFileSync(join(import.meta.dir, '..', 'public', 'sw.js'), 'utf-8')

describe('sw.js — fetch handler se ne sme zavreči', () => {
  test('A: respondWith vedno z .catch — golega respondWith(fetch…) NI', () => {
    expect(SW).toContain('e.respondWith(')
    expect(SW).toContain('.catch((err) =>')
    // gola oblika (vzrok produkcije napake): respondWith(fetch(...) ) takoj
    // zaprto — brez .catch med njima. Moja veljavna koda ima .catch → se ne ujame.
    expect(SW).not.toMatch(/respondWith\(\s*fetch\([^)]*\)\s*\)/)
  })

  test('B: AbortError → Response.error() (prekinjena navigacija ni "offline")', () => {
    expect(SW).toContain("err.name === 'AbortError'")
    expect(SW).toContain('return Response.error()')
  })

  test('C: navigacija + padec omrežja → offline HTML503 (no-store, brez blagovne znamke)', () => {
    expect(SW).toContain("e.request.mode === 'navigate'")
    expect(SW).toContain('status: 503')
    expect(SW).toContain("'Content-Type': 'text/html; charset=utf-8'")
    expect(SW).toContain("'Cache-Control': 'no-store'")
    // offline stran DELUJE brez omrežja — brez zunanjih URL-jev/CSS povezav.
    // Blok OMEJIMO na HTML (do sekcije OPS-7) — sicer bi segel v push handler
    // (ki kanonično ime sme imeti2×, v1801).
    const start = SW.indexOf('Povezava prekinjena')
    const end = SW.indexOf('// OPS-7')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const offlineBlock = SW.slice(start, end)
    expect(offlineBlock).not.toMatch(/https?:\/\//)
    expect(offlineBlock).not.toMatch(/<link|@import|src=/)
    // kanonično ime je rezervirano za2× push handler (v1801) — tukaj NE
    expect(offlineBlock).not.toContain('RestaurantOS')
  })

  test('D: API/asseti ob padcu omrežja → prazen503 (klicatelji obravnavajo napako)', () => {
    expect(SW).toContain("return new Response('', { status: 503, statusText: 'Offline' })")
  })

  test('E: network-only passthrough BREZ predpomnilnika (OPS-2: stale chunk-i)', () => {
    expect(SW).toContain("if (e.request.method !== 'GET') return")
    expect(SW).not.toContain('caches.open')
    expect(SW).not.toContain('cache.put')
    expect(SW).not.toContain('CacheStorage')
  })
})