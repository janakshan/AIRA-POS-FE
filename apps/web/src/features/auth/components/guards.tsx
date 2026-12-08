import { isApiError } from '@rbp/api-client';
import { LoadingState } from '@rbp/ui';
import { type ReactNode, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation } from 'react-router';
import { AccessDenied } from '@/components/access-denied';
import { QueryError } from '@/components/query-error';
import { OfflineNotice } from '@/layouts/components/a11y';
import { offline } from '@/lib/api';
import type { AccessRequirement } from '@/navigation/nav-config';
import { useSessionStore } from '@/stores/session-store';
import { useMe } from '../api/queries';
import { useAccess } from '../hooks/use-access';

/**
 * Full-page wait before the layouts (and their offline banner) mount. Opened offline, the app
 * shell comes from the service worker and /me waits for the connection: say why it's waiting.
 */
function BootLoader() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col">
      <OfflineNotice />
      <LoadingState label={t('states.loading')} className="flex-1" />
    </div>
  );
}

/** Requires a signed-in user with a resolved /me context. */
export function RequireAuth() {
  const token = useSessionStore((s) => s.accessToken);
  const setLocation = useSessionStore((s) => s.setLocation);
  const location = useLocation();
  const me = useMe();

  const locationRejected = isApiError(me.error) && me.error.code === 'LOCATION_NOT_ALLOWED';
  useEffect(() => {
    if (locationRejected) setLocation(null);
  }, [locationRejected, setLocation]);
  // Offline selling: is this device an offline till? Starts or stops the sync worker.
  useEffect(() => {
    if (me.data) void offline.updateFromMe(me.data);
  }, [me.data]);

  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (me.data) return <Outlet />;
  if (me.isError && !locationRejected) {
    return <QueryError error={me.error} onRetry={() => void me.refetch()} className="min-h-dvh" />;
  }
  return <BootLoader />;
}

/** Requires an operating location to be selected (AUTH-003). */
export function RequireLocation() {
  const { data: me, isPlaceholderData } = useMe();
  const location = useLocation();
  // Right after a location is chosen, /me for that location is still loading (or showing the
  // previous response). Only redirect once a fresh response confirms there is no location.
  if (!me || (!me.currentLocation && isPlaceholderData)) {
    return <BootLoader />;
  }
  if (!me.currentLocation) {
    return <Navigate to="/select-location" replace state={{ from: location.pathname }} />;
  }
  return <Outlet />;
}

/** Feature + permission gate. Shows a 403 state rather than hiding (SCN-006). */
export function RequireAccess({ children, ...req }: AccessRequirement & { children: ReactNode }) {
  const { check } = useAccess();
  const result = check(req);
  if (!result.allowed) return <AccessDenied result={result} />;
  return <>{children}</>;
}
