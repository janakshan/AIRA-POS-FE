import { OfflineBanner } from '@rbp/ui';
import { useTranslation } from 'react-i18next';
import { OfflineTillBanner } from '@/features/offline/components/offline-status';
import { useOfflineStore } from '@/features/offline/offline-store';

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
  if (enabled) return tillOffline ? <OfflineTillBanner /> : null;
  return <OfflineBanner label={t('shell.offline')} />;
}
