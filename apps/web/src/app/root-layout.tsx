import { lazy, Suspense } from 'react';
import { Outlet, ScrollRestoration, useLocation } from 'react-router';
import { DISPLAY_PATH } from '@/features/customer-display/lib/channel';
import { EmployeePinDialog } from '@/features/auth/components/employee-pin-dialog';
import { ReasonPromptDialog } from '@/features/auth/components/reason-prompt-dialog';
import { NewVersionBanner } from '@/components/new-version-banner';
import { SupportSessionBanner } from '@/components/support-session-banner';
import { env } from '@/lib/env';
import { AppEffects } from './app-effects';

const DevToolsPanel = env.devtoolsEnabled
  ? lazy(() =>
      import('@/features/dev-tools/components/dev-tools-panel').then((m) => ({
        default: m.DevToolsPanel,
      })),
    )
  : null;

/** Root route: app-wide effects and singletons that need router context. */
export function RootLayout() {
  // The customer display faces the customer: no staff prompts or dev tools on it.
  const customerFacing = useLocation().pathname === DISPLAY_PATH;
  return (
    <>
      <AppEffects />
      <Outlet />
      {!customerFacing && <EmployeePinDialog />}
      {!customerFacing && <ReasonPromptDialog />}
      {!customerFacing && <SupportSessionBanner />}
      {!customerFacing && <NewVersionBanner />}
      {DevToolsPanel && !customerFacing && (
        <Suspense fallback={null}>
          <DevToolsPanel />
        </Suspense>
      )}
      <ScrollRestoration />
    </>
  );
}
