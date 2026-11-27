import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingState,
  StatCard,
  StatusBadge,
} from '@rbp/ui';
import { useTenantUsage } from '../api/queries';
import { adminErrorText } from '../lib/error-text';
import { formatDateTime, HEALTH, money } from '../lib/format';
import { SalesChart } from './sales-chart';

/** ADM-004 Usage: is this business actually using the POS? */
export function TenantUsageTab({ tenantId }: { tenantId: string }) {
  const usage = useTenantUsage(tenantId);
  if (usage.isPending) return <LoadingState label="Loading usage…" />;
  if (usage.isError)
    return (
      <ErrorState description={adminErrorText(usage.error)} onRetry={() => void usage.refetch()} />
    );
  const u = usage.data;
  const health = HEALTH[u.health];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Health"
          value={
            <StatusBadge tone={health.tone} className="text-sm">
              {health.label}
            </StatusBadge>
          }
          hint={health.hint}
        />
        <StatCard
          label={`Sales, ${u.days} days`}
          value={money(u.salesValue, u.currency)}
          hint={`${u.salesCount} paid sale${u.salesCount === 1 ? '' : 's'}`}
        />
        <StatCard
          label="Last sale"
          value={<span className="text-base">{formatDateTime(u.lastSaleAt)}</span>}
        />
        <StatCard
          label="Signed in, 7 days"
          value={u.activeUsers7d}
          hint={`Last sign-in ${formatDateTime(u.lastLoginAt)}`}
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Paid sales per day</CardTitle>
        </CardHeader>
        <CardContent>
          {u.salesCount === 0 ? (
            <p className="text-sm text-muted-foreground">
              No paid sales in the last {u.days} days.
            </p>
          ) : (
            <SalesChart days={u.perDay} currency={u.currency} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
