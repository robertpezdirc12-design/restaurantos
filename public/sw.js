/**
 * OPS-4 (v1.67.0) — minimalni service worker za PWA namestitev (tablica).
 * OPS-7 (v1.70.0) — push + notificationclick handler (Web Push, brez cache sprememb).
 *
 * STRATEGIJA: passthrough BREZ predpomnilnika (network-only).
 * Namen je izključno izpolnjevanje pogoja za "namesti aplikacijo" (Android/
 * Chrome zahteva SW z fetch handlerjem) + prejem push obvestil. Kakršno koli
 * predpomnjenje bi tvegalo zastarele Next.js chunk-e (stale cache = error
 * boundary — lekcija iz OPS-2), zato ostaja passthrough.
 */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return
  /* OPS-4 popravek (v1.310.0): fetch se MORA ujeti. Zavrnjena obljuba v
   * respondWith → v produkciji: "FetchEvent … resulted in a network error
   * response: the promise was rejected" + "Uncaught (in promise) TypeError:
   * Failed to fetch at sw.js:15" (opazljivo ob offline/prekinitvi in kadar
   * je bil uporabnikov navigacijski zahtev že prekinjen — AbortError).
   * FetchEvent sme dobiti SAMO Response, zato:
   *  - AbortError → Response.error() (kontrolirana omrežna napaka);
   *  - pravi padec omrežja + navigacija → mini offline stran (503, brez
   *    zunanjih virov — deluje brez povezave; BREZ kanoničnega imena, ker
   *    ga v1801 pinira natanko2× v push handlerju spodaj);
   *  - pravi padec omrežja + ostalo (API/asset) → prazen503 (klicatelji
   *    obravnavajo napako kot katerokoli drugo5xx).
   * Strategija ostaja network-only passthrough — brez predpomnilnika. */
  e.respondWith(
    fetch(e.request).catch((err) => {
      if (err && err.name === 'AbortError') return Response.error()
      if (e.request.mode === 'navigate') {
        return new Response(
          '<!doctype html><html lang="sl"><head><meta charset="utf-8">' +
            '<meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<title>Povezava prekinjena</title></head>' +
            '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
            'font-family:system-ui,-apple-system,sans-serif;background:#f5f5f4;color:#292524">' +
            '<div style="max-width:22rem;padding:1.5rem;text-align:center">' +
            '<p style="font-size:1.125rem;font-weight:600;margin:0 0 .5rem">Povezava prekinjena</p>' +
            '<p style="font-size:.875rem;color:#57534e;margin:0 0 1rem">Internetne povezave ni. Preverite omrežje in poskusite znova.</p>' +
            '<button onclick="location.reload()" style="padding:.5rem 1.25rem;border:0;border-radius:.5rem;' +
            'background:#047857;color:#fff;font-size:.875rem;cursor:pointer">Poskusi znova</button>' +
            '</div></body></html>',
          {
            status: 503,
            statusText: 'Offline',
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'Retry-After': '10',
            },
          },
        )
      }
      return new Response('', { status: 503, statusText: 'Offline' })
    }),
  )
})

// OPS-7: push obvestila (nova naročila → kuhinja/bar, pripravljeno → natakar)
self.addEventListener('push', (e) => {
  let data = { title: 'RestaurantOS', body: '' }
  try {
    if (e.data) data = { ...data, ...e.data.json() }
  } catch (err) {
    if (e.data) data.body = e.data.text().slice(0, 140)
  }
  e.waitUntil(
    self.registration.showNotification(data.title || 'RestaurantOS', {
      body: data.body || '',
      tag: data.tag || undefined,
      data: { url: data.url || '/dashboard' },
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      vibrate: [120, 60, 120],
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || '/dashboard'
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.includes(self.location.origin)) {
          c.navigate(url)
          return c.focus()
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
