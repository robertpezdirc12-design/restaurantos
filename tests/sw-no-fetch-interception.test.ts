import { describe, test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * v1.310.0 (druga revizija) — fetch interceptiranje je BRIŠELO iz sw.js.
 *
 * Zgodovina:
 *  1. original: e.respondWith(fetch(e.request)) brez catch-a →
 *     "FetchEvent … promise was rejected" + "Uncaught (in promise)
 *     TypeError: Failed to fetch at sw.js:15" (produkcija);
 *  2. prvi popravek: catch + sintetična »503 (Offline)« offline stran →
 *     vsak padec navigacije je bil prekrit s stranjo, ki je v DevTools
 *     izgledala kot strežniška503 (status503 + ERR_CACHE_MISS) in
 *     zavajala uporabnika/preglede;
 *  3. TO pogodbo: fetch handlerja NI. Strategija je network-only (brez
 *     predpomnilnika — OPS-2), zato je bil passthrough brez koristi in
 *     samo vir napak. Brskalnik obdela navigacije/zahteve neposredno;
 *     SW obstaja zaradi PUSH obvestil (OPS-7) in namestitve PWA.
 *
 * Pogodba (pin-i):
 *  A. NI addEventListener('fetch' / respondWith — nobene interceptacije;
 *  B. install/activate (skipWaiting + clients.claim) OSTANETA;
 *  C. push + notificationclick (Web Push) OSTANETA;
 *  D. brez Cache API-ja (caches./cache.put) — network-only ostaja;
 *  E. kanonično ime je rezervirano za2× push handler (v1801 pin).
 */

const SW = readFileSync(join(import.meta.dir, '..', 'public', 'sw.js'), 'utf-8')

describe('sw.js — brez fetch interceptiranja (v1.310.0 revizija2)', () => {
  test('A: NI fetch handlerja NI respondWith — navigacije obdela brskalnik', () => {
    expect(SW).not.toContain("addEventListener('fetch'")
    expect(SW).not.toContain('respondWith')
    expect(SW).not.toContain('fetch(e.request)')
  })

  test('B: install/activate ostaneta (skipWaiting + clients.claim)', () => {
    expect(SW).toContain("self.addEventListener('install'")
    expect(SW).toContain('self.skipWaiting()')
    expect(SW).toContain("self.addEventListener('activate'")
    expect(SW).toContain('self.clients.claim()')
  })

  test('C: push in notificationclick (Web Push, OPS-7) ostaneta', () => {
    expect(SW).toContain("self.addEventListener('push'")
    expect(SW).toContain('showNotification')
    expect(SW).toContain("self.addEventListener('notificationclick'")
    expect(SW).toContain('openWindow')
  })

  test('D: brez Cache API-ja — network-only ostaja (OPS-2)', () => {
    expect(SW).not.toContain('caches.open')
    expect(SW).not.toContain('cache.put')
    expect(SW).not.toContain('CacheStorage')
  })

  test('E: kanonično ime samo v push handlerju (v1801 pinira2×)', () => {
    const quoted = SW.match(/'RestaurantOS'/g) || []
    expect(quoted.length).toBe(2)
    // v offline/tekstovnih blokih ga NI več (blok je bil izbrisan)
    expect(SW).not.toContain('Povezava prekinjena')
  })
})