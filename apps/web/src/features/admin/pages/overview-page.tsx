import type { AdminTenantRow } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingState,
  PageHeader,
  StatCard,
  StatusBadge,
} from '@rbp/ui';
import {
  AlertTriangleIcon,
  BuildingIcon,
  CircleCheckIcon,
  CirclePauseIcon,
  HourglassIcon,
  MonitorIcon,
  PlusIcon,
  RepeatIcon,
  StoreIcon,
  TrendingUpIcon,
  UsersIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { Screen } from '@/components/screen';
import { supports } from '@/lib/integration';
import { useAdminAudit, useAdminCan, useAdminTenants, useBillingSummary } from '../api/queries';
import { ActivityList } from '../components/activity-list';
import { NeedsApiNotice } from '../components/needs-api-notice';
import { adminErrorText } from '../lib/error-text';
import { daysUntil, formatDate, HEALTH, money, STATUS_TONES } from '../lib/format';

const SOON_DAYS = 14;

const sum = (rows: AdminTenantRow[], key: 'locationCount' | 'deviceCount' | 'userCount') =>
  rows.some((r) => r[key] !== undefined) ? rows.reduce((n, r) => n + (r[key] ?? 0), 0) : '—';

/** ADM-005 platform at a glance. KPIs come from the tenant list, so they work on the real API. */
export function OverviewPage() {
  const tenants = useAdminTenants();
  const activity = useAdminAudit({ limit: 10 });
  const canCreate = useAdminCan('tenants.create');
  const billing = useBillingSummary().data;

  if (tenants.isPending) return <LoadingState label="Loading the platform…" />;
  if (tenants.isError)
    return (
      <ErrorState
        title="Couldn't load tenants"
        description={adminErrorText(tenants.error)}
        onRetry={() => void tenants.refetch()}
      />
    );

  const rows = tenants.data;
  const count = (status: string) => rows.filter((t) => t.status === status).length;
  const trials = rows
    .filter((t) => t.status === 'TRIAL')
    .map((t) => ({ t, days: t.trialEndsAt ? daysUntil(t.trialEndsAt) : null }))
    .sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity));
  const endingSoon = trials.filter((x) => x.days === null || x.days <= SOON_DAYS);
  const recent = rows
    .filter((t) => t.createdAt)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, 5);
  // Tenants paying for the POS but not using it: worth a call.
  const attention = rows
    .flatMap((t) =>
      t.status !== 'SUSPENDED' && (t.health === 'INACTIVE' || t.health === 'QUIET')
        ? [{ ...t, health: t.health }]
        : [],
    )
    .sort((a, b) => (a.lastActivityAt ?? '').localeCompare(b.lastActivityAt ?? ''));
  const sales30 = rows.flatMap((t) => (t.sales30d ? [t.sales30d] : []));
  const currencies = new Set(sales30.map((x) => x.currency));
  const sales =
    sales30.length && currencies.size === 1
      ? {
          currency: sales30[0]?.currency ?? 'LKR',
          value: sales30.reduce((n, x) => n + x.value, 0),
          count: sales30.reduce((n, x) => n + x.count, 0),
        }
      : null;

  return (
    <Screen id="ADM-005" title="Platform overview">
      <div className="space-y-6">
        <PageHeader
          title="Platform overview"
          description="Every business on the platform, trials to follow up and recent admin activity."
          actions={
            canCreate && (
              <Button asChild>
                <Link to="/admin/tenants/new">
                  <PlusIcon aria-hidden />
                  New tenant
                </Link>
              </Button>
            )
          }
        />

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Tenants" value={rows.length} icon={BuildingIcon} />
          <StatCard label="Active" value={count('ACTIVE')} icon={CircleCheckIcon} />
          <StatCard
            label="On trial"
            value={count('TRIAL')}
            icon={HourglassIcon}
            hint={
              endingSoon.length ? `${endingSoon.length} ending within ${SOON_DAYS} days` : undefined
            }
          />
          <StatCard label="Suspended" value={count('SUSPENDED')} icon={CirclePauseIcon} />
          <StatCard label="Locations" value={sum(rows, 'locationCount')} icon={StoreIcon} />
          <StatCard label="Devices" value={sum(rows, 'deviceCount')} icon={MonitorIcon} />
          <StatCard label="Users" value={sum(rows, 'userCount')} icon={UsersIcon} />
          {sales && (
            <StatCard
              label="Sales, 30 days"
              value={money(sales.value, sales.currency)}
              hint={`${sales.count} paid sales on the platform`}
              icon={TrendingUpIcon}
            />
          )}
          {billing && (
            <>
              <StatCard
                label="Monthly recurring"
                value={money(billing.mrr, billing.currency)}
                icon={RepeatIcon}
              />
              <Link to="/admin/billing" className="rounded-xl focus-ring">
                <StatCard
                  label="Overdue"
                  value={money(billing.overdueAmount, billing.currency)}
                  hint={`${billing.overdueTenants} business${billing.overdueTenants === 1 ? '' : 'es'} · view billing`}
                  icon={AlertTriangleIcon}
                  className="h-full hover:bg-accent/50"
                />
              </Link>
            </>
          )}
        </div>

        {attention.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Needs attention</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {attention.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-3 py-2">
                    <Link
                      to={`/admin/tenants/${t.id}?tab=usage`}
                      className="min-w-0 flex-1 truncate font-medium hover:underline"
                    >
                      {t.name}
                    </Link>
                    <StatusBadge size="sm" tone={HEALTH[t.health].tone}>
                      {HEALTH[t.health].label}
                    </StatusBadge>
                    <span className="text-xs whitespace-nowrap text-muted-foreground">
                      {t.lastActivityAt
                        ? `Last activity ${formatDate(t.lastActivityAt)}`
                        : 'Never used'}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Trials ending within {SOON_DAYS} days</CardTitle>
            </CardHeader>
            <CardContent>
              {endingSoon.length === 0 ? (
                <p className="text-sm text-muted-foreground">No trials ending soon.</p>
              ) : (
                <ul className="divide-y">
                  {endingSoon.map(({ t, days }) => (
                    <li key={t.id} className="flex items-center gap-3 py-2">
                      <Link
                        to={`/admin/tenants/${t.id}`}
                        className="min-w-0 flex-1 truncate font-medium hover:underline"
                      >
                        {t.name}{' '}
                        <span className="font-mono text-xs text-muted-foreground">{t.code}</span>
                      </Link>
                      <StatusBadge
                        size="sm"
                        status="TRIAL"
                        tone={days !== null && days <= 3 ? 'danger' : 'warning'}
                      >
                        {days === null
                          ? 'No end date'
                          : days < 0
                            ? `Ended ${-days}d ago`
                            : days === 0
                              ? 'Ends today'
                              : `${days}d left`}
                      </StatusBadge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent sign-ups</CardTitle>
            </CardHeader>
            <CardContent>
              {recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">No sign-up dates from the server.</p>
              ) : (
                <ul className="divide-y">
                  {recent.map((t) => (
                    <li key={t.id} className="flex items-center gap-3 py-2">
                      <Link
                        to={`/admin/tenants/${t.id}`}
                        className="min-w-0 flex-1 truncate font-medium hover:underline"
                      >
                        {t.name}
                      </Link>
                      <StatusBadge size="sm" status={t.status} tone={STATUS_TONES[t.status]} />
                      <span className="text-xs whitespace-nowrap text-muted-foreground">
                        {formatDate(t.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent platform activity</CardTitle>
          </CardHeader>
          <CardContent>
            {supports('adminAudit') ? (
              <ActivityList query={activity} showTenant />
            ) : (
              <NeedsApiNotice
                capability="adminAudit"
                text="The server doesn't keep a platform activity log yet."
              />
            )}
          </CardContent>
        </Card>
      </div>
    </Screen>
  );
}
