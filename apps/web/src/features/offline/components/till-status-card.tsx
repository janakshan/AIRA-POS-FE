import { Alert, Button } from '@rbp/ui';
import { formatElapsed } from '@rbp/utils';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { api } from '@/lib/api';
import { isScreenLive } from '@/navigation/nav-config';
import { useSessionStore } from '@/stores/session-store';
import { tillsToWatch } from '../till-status';

/** A till not heard from for this long while it has sales waiting counts as "not uploading". */
const QUIET_MS = 10 * 60_000;

/**
 * Dashboard card (FRONTEND_TICKET_OFFLINE_07): offline tills of this location that still have
 * sales to upload, or aren't ready to sell offline. Nothing shows when every till is up to date,
 * the shop doesn't sell offline, or the server lacks the sync module (Settings → Offline sync
 * still pending).
 */
export function TillStatusCard() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const { can } = useAccess();
  const locationId = useSessionStore((s) => s.locationId);
  const shown =
    !!me?.tenant.offlineSelling && isScreenLive('offlineSync') && can('report.audit.view');
  const tills = useQuery({
    queryKey: ['offline-sync', 'tills', locationId],
    queryFn: ({ signal }) => api.sync.tills(signal),
    enabled: shown,
    refetchInterval: 60_000,
  });
  if (!shown || !tills.data) return null;
  const watch = tillsToWatch(tills.data);
  if (!watch.length) return null;
  const now = tills.dataUpdatedAt;
  return (
    <Alert
      tone="warning"
      title={t('offline.dashboard.title', { count: watch.length })}
      action={
        <Button asChild variant="outline" size="sm">
          <Link to="/settings/offline-sync">{t('offline.dashboard.open')}</Link>
        </Button>
      }
    >
      <ul className="mt-1 space-y-0.5 text-sm">
        {watch.map((till) => {
          const quiet = !till.lastSeenAt || now - new Date(till.lastSeenAt).getTime() > QUIET_MS;
          return (
            <li key={till.deviceId}>
              <span className="font-medium">
                {till.deviceName}
                {till.tillCode && ` (${till.tillCode})`}
              </span>
              {': '}
              {till.pendingRecords > 0
                ? t('offline.dashboard.waiting', { count: till.pendingRecords })
                : t('offline.dashboard.notReady')}
              {till.pendingRecords > 0 &&
                quiet &&
                ` · ${t('offline.dashboard.lastSeen', {
                  time: till.lastSeenAt ? formatElapsed(till.lastSeenAt) : t('offline.tills.never'),
                })}`}
            </li>
          );
        })}
      </ul>
    </Alert>
  );
}
