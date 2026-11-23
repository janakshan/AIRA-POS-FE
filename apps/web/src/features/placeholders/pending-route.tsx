import { Alert, Button } from '@rbp/ui';
import { useTranslation } from 'react-i18next';
import { Link, Outlet } from 'react-router';
import { AccessDenied } from '@/components/access-denied';
import { useAccess } from '@/features/auth/hooks/use-access';
import { env } from '@/lib/env';
import { SCREEN_ENDPOINTS, useOnlyConnected } from '@/lib/integration';
import type { NavItem } from '@/navigation/nav-config';
import { NeedsApiPage } from './needs-api-page';

/**
 * Route for a screen the server doesn't serve yet. Normally the real screen runs on demo data
 * under a Needs API banner; with "connected modules only" (or no demo data) the info page shows.
 */
export function PendingRoute({ item }: { item: NavItem }) {
  const onlyConnected = useOnlyConnected();
  const { check, checkPending } = useAccess();
  const pending = checkPending(item);
  if (!pending.allowed && !check(item).allowed) return <AccessDenied result={pending} />;
  if (onlyConnected || !env.demoData) return <NeedsApiPage item={item} />;
  return (
    <div className="space-y-4">
      <PendingBanner item={item} />
      <Outlet />
    </div>
  );
}

/** Says the screen shows demo data and which endpoints it still needs. */
export function PendingBanner({ item }: { item: NavItem }) {
  const { t } = useTranslation();
  const { can } = useAccess();
  const endpoints = SCREEN_ENDPOINTS[item.key] ?? [];
  return (
    <Alert
      tone="warning"
      title={t('needsApi.bannerTitle')}
      action={
        can('settings.manage') ? (
          <Button asChild variant="outline" size="sm">
            <Link to="/settings/api-integration">{t('needsApi.seeAll')}</Link>
          </Button>
        ) : undefined
      }
    >
      <p>{t('needsApi.bannerDescription', { screen: t(`nav:items.${item.key}`) })}</p>
      {endpoints.length > 0 && (
        <p className="mt-1 font-mono text-xs">
          {t('needsApi.endpointsTitle')}: {endpoints.join(' · ')}
        </p>
      )}
    </Alert>
  );
}
