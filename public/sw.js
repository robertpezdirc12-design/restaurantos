/**
 * OPS-4 (v1.67.0) — minimalni service worker za PWA namestitev (tablica).
 * OPS-7 (v1.70.0) — push + notificationclick handler (Web Push).
 *
 * STRATEGIJA: BREZ fetch handlerja in BREZ predpomnilnika (network-only).
 *
 * V1.310.0 — fetch interceptiranje je bilo ODSTRANJENO (namerno):
 *  - strategija je itak network-only (brez cache; OPS-2 lekcija: zastareli
 *    Next.js chunk-i = error boundary), zato je bil fetch-interceptor
 *    čisti passthrough BREZ ene same koristi;
 *  - imel pa je dve škodi: (1) zavrnjena obljuba → »FetchEvent … promise
 *    was rejected« + »Uncaught (in promise) TypeError: Failed to fetch«;
 *  - (2) po popravku je bil vsak padec navigacije prekrit s sintetično
 *    »503 (Offline)« stranjo (v DevTools: status503 + ERR_CACHE_MISS),
 *    kar je zavajajoče — brskalnik ima lastno offline stran in natanko
 *    to pokaže, kadar povezava zares pade;
 *  - namestitev PWA od Chrome2021 NE zahteva več fetch handlerja
 *    (manifest + HTTPS zadoščata); ta SW obstaja zaradi PUSH obvestil.
 * Navigacije in zahteve zato obdeluje BRSKALNIK neposredno — brez
 * vmesnega sloja, ki bi lahko spodletel.
 */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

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