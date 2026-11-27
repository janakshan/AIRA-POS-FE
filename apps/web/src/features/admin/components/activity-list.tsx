import type { AdminAuditEvent } from '@rbp/types';
import { ErrorState, Skeleton } from '@rbp/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { Link } from 'react-router';
import { adminErrorText } from '../lib/error-text';
import { formatDateTime, humanize } from '../lib/format';

/** Platform audit events, newest first (ADM-004 Activity, ADM-005). */
export function ActivityList({
  query,
  showTenant,
}: {
  query: UseQueryResult<AdminAuditEvent[]>;
  showTenant?: boolean;
}) {
  if (query.isPending)
    return (
      <div className="space-y-2">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </div>
    );
  if (query.isError)
    return (
      <ErrorState
        title="Couldn't load activity"
        description={adminErrorText(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  if (query.data.length === 0)
    return <p className="text-sm text-muted-foreground">No activity yet.</p>;
  return (
    <ol className="divide-y">
      {query.data.map((e) => (
        <li key={e.id} className="grid gap-0.5 py-2.5 sm:grid-cols-[11rem_1fr]">
          <time dateTime={e.at} className="text-xs text-muted-foreground tabular-nums">
            {formatDateTime(e.at)}
          </time>
          <div className="min-w-0 text-sm">
            <p>
              {showTenant && (
                <>
                  <Link to={`/admin/tenants/${e.tenantId}`} className="font-medium hover:underline">
                    {e.tenantName || e.tenantCode}
                  </Link>
                  {' · '}
                </>
              )}
              {e.summary}
            </p>
            <p className="text-xs text-muted-foreground">
              {humanize(e.action)} · {e.actor}
              {e.reason && <> · Reason: {e.reason}</>}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
