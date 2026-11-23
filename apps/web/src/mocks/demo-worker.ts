import { http, passthrough } from 'msw';
import { setupWorker } from 'msw/browser';
import { handlers } from './handlers';

const isDemoRequest = (request: Request) =>
  /^Bearer\s+mock\./i.test(request.headers.get('Authorization') ?? '');

/**
 * Real mode with demo data: the browser mock serves only requests carrying the demo token (the
 * modules the server lacks); every other request goes to the server untouched.
 */
export async function startDemoApi() {
  const worker = setupWorker(
    http.all('*', ({ request }) => (isDemoRequest(request) ? undefined : passthrough())),
    ...handlers,
  );
  await worker.start({ onUnhandledRequest: 'bypass', quiet: true });
}
