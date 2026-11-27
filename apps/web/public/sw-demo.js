/* eslint-disable */
/**
 * Demo-data service worker (real mode with demo data): MSW answering the demo-token requests
 * (src/mocks/demo-worker.ts) and passing everything else through.
 *
 * Do not import the Workbox app-shell cache (sw.js) here. One build did, and it made the site
 * reload in a loop: precaching ~200 files takes about a minute on a real connection, and for that
 * whole time MSW's worker.start() saw its worker registered but not controlling the page, so it
 * called location.reload() on every page load.
 *
 * Keep this URL. Browsers that installed that build check this file for updates. The activate step
 * below deletes the Workbox caches it left, so their next page load comes from the network again.
 */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith('workbox-')).map((key) => caches.delete(key))),
      ),
  );
});
importScripts('/mockServiceWorker.js');
