import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { preloadLanguage } from './app/i18n';
import './styles.css';
import { AppProviders } from './app/providers';
import { router } from './app/router';
import { markDemoApiReady } from './lib/demo-ready';
import { env } from './lib/env';
import { useUiStore } from './stores/ui-store';

async function bootstrap() {
  // Tamil/Sinhala are lazy chunks: fetch the saved choice now rather than after /me resolves.
  preloadLanguage(useUiStore.getState().language);

  if (env.isMock) {
    const { startMockApi } = await import('./mocks/browser');
    await startMockApi();
  } else if (env.demoData) {
    // Modules the server lacks run on demo data (worker: public/sw-demo.js).
    // Not awaited: the handlers + seed chunk is large, so render first. Only demo-token requests
    // wait for the worker (lib/demo-ready.ts); login and server data don't.
    void import('./mocks/demo-worker')
      .then(({ startDemoApi }) => startDemoApi())
      .catch((error: unknown) => console.error('Demo data unavailable', error))
      .finally(markDemoApiReady);
  } else if ('serviceWorker' in navigator) {
    // PWA app-shell caching (online-first). Disabled in mock mode so it can't conflict with MSW.
    const { registerSW } = await import('virtual:pwa-register');
    registerSW({ immediate: true });
  }

  const container = document.getElementById('root');
  if (!container) throw new Error('#root element missing');
  createRoot(container).render(
    <StrictMode>
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );
}

void bootstrap();
