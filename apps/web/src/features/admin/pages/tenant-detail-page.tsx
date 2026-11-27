import type { AdminTenantDetail } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@rbp/ui';
import { PencilIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { NeedsApi } from '@/components/needs-api';
import { Screen } from '@/components/screen';
import { supports } from '@/lib/integration';
import { useAdminAudit, useAdminCan, useAdminTenant } from '../api/queries';
import { ActivityList } from '../components/activity-list';
import { NeedsApiNotice } from '../components/needs-api-notice';
import { type OneTimeSecret, OneTimeSecretDialog } from '../components/one-time-secret-dialog';
import { StatusActions } from '../components/status-actions';
import { TenantLocationsTab } from '../components/tenant-locations-tab';
import { TenantPlanTab } from '../components/tenant-plan-tab';
import { TenantBillingTab } from '../components/tenant-billing-tab';
import { TenantUsageTab } from '../components/tenant-usage-tab';
import { TenantUsersTab } from '../components/tenant-users-tab';
import { EditBusinessDialog } from '../components/edit-business-dialog';
import { UsageMeter } from '../components/usage-meter';
import { adminErrorText } from '../lib/error-text';
import { daysUntil, formatDate, STATUS_TONES } from '../lib/format';
import { FEATURE_LABELS, LANGUAGE_LABELS } from '../lib/draft';

const TABS = ['overview', 'usage', 'plan', 'billing', 'locations', 'users', 'activity'] as const;
type Tab = (typeof TABS)[number];

/** ADM-004 one tenant: overview, plan, locations & devices, users, activity; status actions. */
export function TenantDetailPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '')
    ? (params.get('tab') as Tab)
    : 'overview';
  const tenant = useAdminTenant(id);
  const [secret, setSecret] = useState<OneTimeSecret | null>(null);
  const canBilling = useAdminCan('billing.view');

  if (tenant.isPending) return <LoadingState label="Loading tenant…" />;
  if (tenant.isError)
    return (
      <ErrorState
        title="Couldn't load this tenant"
        description={adminErrorText(tenant.error)}
        onRetry={() => void tenant.refetch()}
      />
    );

  const t = tenant.data;
  return (
    <Screen id="ADM-004" title={t.name}>
      <div className="space-y-4">
        <PageHeader
          eyebrow={
            <Link to="/admin/tenants" className="text-sm text-muted-foreground hover:underline">
              ← Tenants
            </Link>
          }
          title={
            <span className="flex flex-wrap items-center gap-2">
              {t.name}
              <span className="font-mono text-base font-normal text-muted-foreground">
                {t.code}
              </span>
              <StatusBadge
                status={t.status}
                tone={STATUS_TONES[t.status]}
                className="text-xs font-medium"
              />
            </span>
          }
          description={<StatusLine tenant={t} />}
          actions={<StatusActions tenant={t} />}
        />

        {t.partial && (
          <NeedsApiNotice
            capability="adminTenantDetail"
            text="The server only lists tenants, so this page shows what the list says."
          />
        )}

        <Tabs
          value={tab}
          onValueChange={(v) => setParams(v === 'overview' ? {} : { tab: v }, { replace: true })}
        >
          <TabsList className="max-w-full overflow-x-auto">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="usage">Usage</TabsTrigger>
            <TabsTrigger value="plan">Plan</TabsTrigger>
            {canBilling && <TabsTrigger value="billing">Billing</TabsTrigger>}
            <TabsTrigger value="locations">Locations & devices</TabsTrigger>
            <TabsTrigger value="users">Users</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="pt-2">
            <OverviewTab tenant={t} />
          </TabsContent>
          <TabsContent value="usage" className="pt-2">
            {supports('adminUsage') ? (
              <TenantUsageTab tenantId={t.id} />
            ) : (
              <NeedsApiNotice capability="adminUsage" text="The server doesn't report usage yet." />
            )}
          </TabsContent>
          <TabsContent value="plan" className="pt-2">
            {/* Re-mount on server changes so the form starts from what was saved. */}
            <TenantPlanTab key={JSON.stringify([t.features, t.limits])} tenant={t} />
          </TabsContent>
          <TabsContent value="billing" className="pt-2">
            {supports('adminBilling') ? (
              <TenantBillingTab tenant={t} />
            ) : (
              <NeedsApiNotice capability="adminBilling" text="The server has no billing yet." />
            )}
          </TabsContent>
          <TabsContent value="locations" className="pt-2">
            {t.partial ? (
              <NeedsApiNotice
                capability="adminTenantDetail"
                text="Locations and devices need the tenant detail endpoint."
              />
            ) : (
              <TenantLocationsTab tenant={t} onSecret={setSecret} />
            )}
          </TabsContent>
          <TabsContent value="users" className="pt-2">
            {t.partial ? (
              <NeedsApiNotice
                capability="adminTenantDetail"
                text="Users need the tenant detail endpoint."
              />
            ) : (
              <TenantUsersTab tenant={t} onSecret={setSecret} />
            )}
          </TabsContent>
          <TabsContent value="activity" className="pt-2">
            <ActivityTab tenantId={t.id} />
          </TabsContent>
        </Tabs>
      </div>
      <OneTimeSecretDialog secret={secret} onClose={() => setSecret(null)} />
    </Screen>
  );
}

function StatusLine({ tenant: t }: { tenant: AdminTenantDetail }) {
  if (t.status === 'SUSPENDED')
    return <>Suspended{t.suspendedReason ? `: ${t.suspendedReason}` : ''}. Staff can't sign in.</>;
  if (t.status === 'TRIAL') {
    if (!t.trialEndsAt) return <>On trial, no end date.</>;
    const days = daysUntil(t.trialEndsAt);
    return (
      <>
        Trial {days >= 0 ? 'ends' : 'ended'} on {formatDate(t.trialEndsAt)}
        {days >= 0 ? ` (${days} day${days === 1 ? '' : 's'} left)` : ''}.
      </>
    );
  }
  return <>Active{t.createdAt ? ` since ${formatDate(t.createdAt)}` : ''}.</>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

function OverviewTab({ tenant: t }: { tenant: AdminTenantDetail }) {
  const canEdit = useAdminCan('tenants.edit');
  const [editing, setEditing] = useState(false);
  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <Card>
        <CardHeader className="flex flex-row items-center gap-2">
          <CardTitle className="mr-auto text-base">Business</CardTitle>
          {!t.partial && (
            <NeedsApi capability="adminUsers">
              <Button
                variant="outline"
                size="sm"
                disabled={!canEdit}
                onClick={() => setEditing(true)}
              >
                <PencilIcon aria-hidden />
                Edit
              </Button>
            </NeedsApi>
          )}
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Row label="Name">{t.name}</Row>
            {t.tagline && <Row label="Business type">{t.tagline}</Row>}
            {t.logoText && <Row label="Logo text">{t.logoText}</Row>}
            {t.phone && <Row label="Phone">{t.phone}</Row>}
            {t.taxRegNo && <Row label="Tax reg. no.">{t.taxRegNo}</Row>}
            {t.currency && (
              <Row label="Currency / timezone">
                {t.currency} · {t.timezone ?? '—'}
              </Row>
            )}
            {t.languages && (
              <Row label="Languages">
                {t.languages.map((l) => LANGUAGE_LABELS[l as 'en'] ?? l).join(', ')}
                {t.defaultLanguage &&
                  ` (default ${LANGUAGE_LABELS[t.defaultLanguage as 'en'] ?? t.defaultLanguage})`}
              </Row>
            )}
            <Row label="Created">{formatDate(t.createdAt)}</Row>
            <Row label="Features">
              {t.features.length
                ? t.features.map((f) => FEATURE_LABELS[f as 'KOT'] ?? f).join(', ')
                : '—'}
            </Row>
            <Row label="Tenant id">
              <code className="font-mono text-xs">{t.id}</code>
            </Row>
          </dl>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Usage</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <UsageMeter label="Locations" used={t.usage.locations} limit={t.limits.locations} />
          <UsageMeter label="Devices" used={t.usage.devices} limit={t.limits.devices} />
          <UsageMeter label="Users" used={t.usage.users} limit={t.limits.users} />
          <p className="text-xs text-muted-foreground">
            Active only. Change limits on the Plan tab.
          </p>
        </CardContent>
      </Card>
      <EditBusinessDialog tenant={t} open={editing} onOpenChange={setEditing} />
    </div>
  );
}

function ActivityTab({ tenantId }: { tenantId: string }) {
  const activity = useAdminAudit({ tenantId });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Activity</CardTitle>
      </CardHeader>
      <CardContent>
        {supports('adminAudit') ? (
          <ActivityList query={activity} />
        ) : (
          <NeedsApiNotice
            capability="adminAudit"
            text="The server doesn't keep a platform activity log yet."
          />
        )}
      </CardContent>
    </Card>
  );
}
