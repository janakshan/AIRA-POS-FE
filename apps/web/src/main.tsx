import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { preloadLanguage } from './app/i18n';
import './styles.css';
import { AppProviders } from './app/providers';
import { router } from './app/router';
import { env } from './lib/env';
import { useUiStore } from './stores/ui-store';

async function bootstrap() {
  // Tamil/Sinhala are lazy chunks: fetch the saved choice now rather than after /me resolves.
  preloadLanguage(useUiStore.getState().language);

  if (env.isMock) {
    const { startMockApi } = await import('./mocks/browser');
    await startMockApi();
  } else if ('serviceWorker' in navigator) {
    // PWA app-shell caching (online-first). Disabled in mock mode so it can't conflict with MSW.
    // Registering /sw.js also replaces the old demo-data worker (/sw-demo.js) in browsers that
    // still have it: one worker per scope.
    const { registerSW } = await import('virtual:pwa-register');
    const { onAppUpdated } = await import('./features/offline/offline-store');
    registerSW({ immediate: true, onNeedReload: onAppUpdated });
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
