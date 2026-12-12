// The old www.transpo.site (Lovable app) installed a service worker at /sw.js that keeps showing
// the old site from cache. Browsers re-download this file on their next visit; this version
// clears the old caches, removes itself and reloads open tabs so they get the current site.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: "window" })) client.navigate(client.url);
  })());
});
