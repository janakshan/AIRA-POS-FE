import { Button } from '@rbp/ui';
import { RotateCwIcon, SparklesIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNewVersion } from '@/lib/use-new-version';

/**
 * A-379: "A new version is ready — Reload". Never reloads by itself, so a sale in progress isn't
 * cut off; the bill on the till survives the reload (it's kept on this device).
 */
export function NewVersionBanner() {
  const { t } = useTranslation();
  const newer = useNewVersion();
  if (!newer) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-overlay flex justify-center p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="flex items-center gap-3 rounded-xl bg-primary px-4 py-2 text-primary-foreground shadow-lg">
        <SparklesIcon aria-hidden className="size-5 shrink-0" />
        <span className="font-semibold">{t('newVersion.ready')}</span>
        <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
          <RotateCwIcon /> {t('newVersion.reload')}
        </Button>
      </div>
    </div>
  );
}
