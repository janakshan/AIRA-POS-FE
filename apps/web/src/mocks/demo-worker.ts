import { http, passthrough } from 'msw';
import { setupWorker } from 'msw/browser';
import { adminOnDemoData } from '@/stores/admin-key-store';
import { handlers } from './handlers';

/** Demo-token requests, and every /api/v1/admin/* request (sign-in included) while /admin runs on demo data. */
const isDemoRequest = (request: Request) =>
  /^Bearer\s+mock\./i.test(request.headers.get('Authorization') ?? '') ||
  (new URL(request.url).pathname.startsWith('/api/v1/admin/') &&
    adminOnDemoData(request.headers.get('X-Admin-Key')));

/**
 * Real mode with demo data: the browser mock serves only requests carrying the demo token (the
 * modules the server lacks) and, unless VITE_ADMIN_API=real, the platform admin console; every
 * other request goes to the server untouched.
 */
export async function startDemoApi() {
  const worker = setupWorker(
    http.all('*', ({ request }) => (isDemoRequest(request) ? undefined : passthrough())),
    ...handlers,
  );
  await worker.start({
    // Not /mockServiceWorker.js: see public/sw-demo.js for why this URL must stay.
    serviceWorker: { url: '/sw-demo.js' },
    onUnhandledRequest: 'bypass',
    quiet: true,
  });
}
