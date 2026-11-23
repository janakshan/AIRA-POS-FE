import { Button, Card, EmptyState, PageHeader } from '@rbp/ui';
import { PlugZapIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { NeedsApiBadge } from '@/components/needs-api';
import { Screen } from '@/components/screen';
import { useAccess } from '@/features/auth/hooks/use-access';
import { SCREEN_ENDPOINTS } from '@/lib/integration';
import type { NavItem } from '@/navigation/nav-config';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';

/**
 * Stands in for a screen whose backend isn't connected yet. The real page is never loaded, so
 * it can't call endpoints that don't exist.
 */
export function NeedsApiPage({ item }: { item: NavItem }) {
  const { t } = useTranslation();
  const { can } = useAccess();
  const title = t(`nav:items.${item.key}`);
  const endpoints = SCREEN_ENDPOINTS[item.key] ?? [];
  return (
    <Screen id={item.screenId} title={title} className="space-y-section">
      <PageHeader eyebrow={<PageBreadcrumbs />} title={title} actions={<NeedsApiBadge />} />
      <Card>
        <EmptyState
          icon={PlugZapIcon}
          title={t('needsApi.pageTitle')}
          description={t('needsApi.pageDescription', { screen: title })}
          action={
            can('settings.manage') ? (
              <Button asChild variant="outline">
                <Link to="/settings/api-integration">{t('needsApi.seeAll')}</Link>
              </Button>
            ) : undefined
          }
        />
        {endpoints.length > 0 && (
          <div className="border-t px-6 py-4">
            <p className="text-sm font-medium">{t('needsApi.endpointsTitle')}</p>
            <ul className="mt-2 space-y-1 font-mono text-sm text-muted-foreground">
              {endpoints.map((e) => (
                <li key={e}>{e.includes(' ') ? e : `GET/POST ${e}`}</li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </Screen>
  );
}
