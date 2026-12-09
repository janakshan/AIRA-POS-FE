import { OfflineBanner } from '@rbp/ui';
import { useTranslation } from 'react-i18next';
import { useMe } from '@/features/auth/api/queries';
import { OfflineTillBanner } from '@/features/offline/components/offline-status';
import { useOfflineStore, useOutboxFull, useStaleUploads } from '@/features/offline/offline-store';

/** First focusable element: jumps keyboard users past navigation. */
export function SkipLink() {
  const { t } = useTranslation();
  return (
    <a
      href="#main"
      className="sr-only z-toast rounded-md bg-primary px-4 py-2 text-primary-foreground focus-ring focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
    >
      {t('shell.skipToContent')}
    </a>
  );
}

/**
 * Offline banner. On an offline till it says sales go on and are kept to upload (when the
 * connection monitor says offline, slow internet included); elsewhere that nothing can be saved.
 */
export function OfflineNotice() {
  const { t } = useTranslation();
  const enabled = useOfflineStore((s) => s.enabled);
  const tillOffline = useOfflineStore((s) => s.connection.status === 'offline');
  const stale = useStaleUploads();
  const full = useOutboxFull();
  // Offline till: the banner while offline, and while sales older than 24 h still wait (online
  // but the server keeps refusing or can't be reached).
  // Read before the early return: hooks always run in the same order.
  const shopSellsOffline = !!useMe().data?.tenant.offlineSelling;
  if (enabled) return tillOffline || stale || full ? <OfflineTillBanner /> : null;
  // OFFLINE-04: in a shop with offline tills, say where selling goes on.
  return <OfflineBanner label={t(shopSellsOffline ? 'shell.offlineUseTill' : 'shell.offline')} />;
}
