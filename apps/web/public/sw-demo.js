/* eslint-disable */
/**
 * Retired worker. Until 2026-12-03 this was the demo-data worker (MSW answering the modules the
 * server lacked). Demo data in real mode was removed (docs/MOCK_MODE_PLAN.md, A-410).
 *
 * Keep this URL: browsers that installed the old worker check it for updates, and a worker can
 * only be replaced by a new file at the same address. This version:
 * - has no fetch handler, so every request goes straight to the network;
 * - takes over at once and removes its own registration. The app registers the PWA worker
 *   (/sw.js) on its next load. If /sw.js is already waiting on this registration, it is left
 *   alone, so it is never removed by mistake;
 * - never reloads pages (the 2026-11-24 reload loop came from a worker that did).
 *
 * Test any change on a Cloudflare preview version first (npx wrangler@4 versions upload): a
 * first visit, and a browser that still has the old worker.
 */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const reg = self.registration;
      const replacedBy = [reg.installing, reg.waiting].find(
        (w) => w && !w.scriptURL.endsWith('/sw-demo.js'),
      );
      if (replacedBy) return;
      await reg.unregister();
    })(),
  );
});
