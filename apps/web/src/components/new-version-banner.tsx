import { Button } from '@rbp/ui';
import { RotateCwIcon, SparklesIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useOfflineStore } from '@/features/offline/offline-store';
import { useNewVersion } from '@/lib/use-new-version';

/**
 * A-379: "A new version is ready — Reload". Never reloads by itself, so a sale in progress isn't
 * cut off; the bill on the till survives the reload (it's kept on this device).
 */
export function NewVersionBanner() {
  const { t } = useTranslation();
  const newer = useNewVersion();
  const updateWaiting = useOfflineStore((s) => s.updateWaiting);
  const enabled = useOfflineStore((s) => s.enabled);
  const pending = useOfflineStore((s) => s.sync.pending);
  if (!newer && !updateWaiting) return null;
  // Offline till: reload only once what this version made has uploaded (plan §11).
  const hold = enabled && pending > 0;
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-overlay flex justify-center p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="flex items-center gap-3 rounded-xl bg-primary px-4 py-2 text-primary-foreground shadow-lg">
        <SparklesIcon aria-hidden className="size-5 shrink-0" />
        <span className="font-semibold">
          {hold ? t('newVersion.afterUploads', { count: pending }) : t('newVersion.ready')}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={hold}
          onClick={() => window.location.reload()}
        >
          <RotateCwIcon /> {t('newVersion.reload')}
        </Button>
      </div>
    </div>
  );
}
