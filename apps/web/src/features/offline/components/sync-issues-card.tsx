import { Alert, Button } from '@rbp/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { api } from '@/lib/api';
import { isScreenLive } from '@/navigation/nav-config';
import { useSessionStore } from '@/stores/session-store';

/**
 * Dashboard (FRONTEND_TICKET_OFFLINE_08): offline sales the owner should check (Settings →
 * Offline sync). Shown only when some are open, to people who may see them.
 */
export function SyncIssuesCard() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const { can } = useAccess();
  const locationId = useSessionStore((s) => s.locationId);
  const shown =
    !!me?.tenant.offlineSelling && isScreenLive('offlineSync') && can('sync.issues.view');
  // Same key as the Offline sync page's open list, so checking one there updates this.
  const issues = useQuery({
    queryKey: ['offline-sync', 'issues', locationId, 'OPEN', 'all', 'all'],
    queryFn: ({ signal }) => api.sync.issues({ status: 'OPEN' }, signal),
    enabled: shown,
    staleTime: 60_000,
  });
  const open = issues.data?.total ?? 0;
  if (!shown || !open) return null;
  const high = issues.data?.items.filter((i) => i.severity === 'HIGH').length ?? 0;
  return (
    <Alert
      tone={high ? 'danger' : 'info'}
      title={t('offline.dashboard.issues', { count: open })}
      action={
        <Button asChild variant="outline" size="sm">
          <Link to="/settings/offline-sync">{t('offline.dashboard.review')}</Link>
        </Button>
      }
    >
      {high > 0 && (
        <p className="mt-1 text-sm">{t('offline.dashboard.important', { count: high })}</p>
      )}
    </Alert>
  );
}
