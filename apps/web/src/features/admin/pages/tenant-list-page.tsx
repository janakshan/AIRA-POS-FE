import type { AdminTenantHealth, AdminTenantRow } from '@rbp/types';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadingState,
  PageHeader,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@rbp/ui';
import { BuildingIcon, PlusIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Screen } from '@/components/screen';
import { useListParams } from '@/lib/use-list-params';
import { useAdminCan, useAdminTenants } from '../api/queries';
import { adminErrorText } from '../lib/error-text';
import { daysUntil, formatDate, HEALTH, money, STATUS_TONES } from '../lib/format';

const ALL = '__all__';
const STATUSES = ['ACTIVE', 'TRIAL', 'SUSPENDED'];

function limitsText(t: AdminTenantRow): string {
  const { locations, devices, users } = t.limits;
  const parts = [
    locations !== undefined && `${locations} loc`,
    devices !== undefined && `${devices} dev`,
    users !== undefined && `${users} users`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : '—';
}

/** ADM-001 every tenant on the platform. */
export function TenantListPage() {
  const list = useListParams({ filterKeys: ['status', 'health'] });
  const [query, setQuery] = useState(list.search);
  const tenants = useAdminTenants();
  const canCreate = useAdminCan('tenants.create');
  const status = list.filters.status ?? ALL;
  const health = list.filters.health ?? ALL;

  const rows = useMemo(() => {
    const q = list.search.trim().toLowerCase();
    return (tenants.data ?? [])
      .filter((t) => status === ALL || t.status === status)
      .filter((t) => health === ALL || t.health === health)
      .filter((t) => !q || t.name.toLowerCase().includes(q) || t.code.toLowerCase().includes(q))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [tenants.data, list.search, status, health]);

  return (
    <Screen id="ADM-001" title="Tenants">
      <div className="space-y-4">
        <PageHeader
          title="Tenants"
          description="Businesses on the platform. A new tenant gets its first location, owner login, roles and devices in one step."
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
        <FilterBar
          search={
            <SearchInput
              value={query}
              onValueChange={setQuery}
              onSearch={list.setSearch}
              placeholder="Search name or code"
              aria-label="Search tenants"
            />
          }
          filters={
            <>
              <Select
                value={status}
                onValueChange={(v) => list.setFilter('status', v === ALL ? null : v)}
              >
                <SelectTrigger className="w-full md:w-44" aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All statuses</SelectItem>
                  {STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s.charAt(0) + s.slice(1).toLowerCase()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={health}
                onValueChange={(v) => list.setFilter('health', v === ALL ? null : v)}
              >
                <SelectTrigger className="w-full md:w-44" aria-label="Health">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Any health</SelectItem>
                  {(Object.keys(HEALTH) as AdminTenantHealth[]).map((h) => (
                    <SelectItem key={h} value={h}>
                      {HEALTH[h].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          }
        />

        {tenants.isPending ? (
          <LoadingState label="Loading tenants…" />
        ) : tenants.isError ? (
          <ErrorState
            title="Couldn't load tenants"
            description={adminErrorText(tenants.error)}
            onRetry={() => void tenants.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={BuildingIcon}
            title={tenants.data.length ? 'No tenants match' : 'No tenants yet'}
            description={
              tenants.data.length
                ? 'Try another search or status.'
                : 'Create the first business on the platform.'
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Health</TableHead>
                  <TableHead>Features</TableHead>
                  <TableHead>Limits</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((t) => (
                  <TableRow key={t.id || t.code}>
                    <TableCell className="font-mono text-sm">{t.code}</TableCell>
                    <TableCell className="font-medium">
                      <Link to={`/admin/tenants/${t.id}`} className="focus-ring hover:underline">
                        {t.name}
                      </Link>
                      {t.locationCount !== undefined && (
                        <span className="block text-xs font-normal text-muted-foreground">
                          {t.locationCount} location{t.locationCount === 1 ? '' : 's'}
                          {t.userCount !== undefined && ` · ${t.userCount} users`}
                          {t.deviceCount !== undefined && ` · ${t.deviceCount} devices`}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge
                        status={t.status}
                        {...(STATUS_TONES[t.status] ? { tone: STATUS_TONES[t.status] } : {})}
                      />
                      {t.status === 'TRIAL' && t.trialEndsAt && (
                        <span className="block pt-1 text-xs whitespace-nowrap text-muted-foreground">
                          {daysUntil(t.trialEndsAt) >= 0
                            ? `Ends in ${daysUntil(t.trialEndsAt)}d`
                            : 'Trial ended'}
                        </span>
                      )}
                      {t.status === 'SUSPENDED' && t.suspendedReason && (
                        <span className="block max-w-40 truncate pt-1 text-xs text-muted-foreground">
                          {t.suspendedReason}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      {t.health ? (
                        <StatusBadge
                          size="sm"
                          tone={HEALTH[t.health].tone}
                          title={HEALTH[t.health].hint}
                        >
                          {HEALTH[t.health].label}
                        </StatusBadge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                      {t.sales30d && (
                        <span className="block pt-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                          {money(t.sales30d.value, t.sales30d.currency)} / 30d
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex max-w-md flex-wrap gap-1">
                        {t.features.length ? (
                          t.features.map((f) => (
                            <Badge key={f} variant="secondary" className="font-mono text-[10px]">
                              {f}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{limitsText(t)}</TableCell>
                    <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                      {formatDate(t.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </Screen>
  );
}
