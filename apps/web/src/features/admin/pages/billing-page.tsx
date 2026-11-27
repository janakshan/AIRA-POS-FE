import type { AdminInvoiceStatus } from '@rbp/types';
import {
  Card,
  CardContent,
  ErrorState,
  ForbiddenState,
  LoadingState,
  PageHeader,
  StatCard,
  Tabs,
  TabsList,
  TabsTrigger,
} from '@rbp/ui';
import { AlertTriangleIcon, BanknoteIcon, CalendarClockIcon, RepeatIcon } from 'lucide-react';
import { Screen } from '@/components/screen';
import { supports } from '@/lib/integration';
import { useListParams } from '@/lib/use-list-params';
import { useAdminCan, useAdminTenants, useBillingSummary, useInvoices } from '../api/queries';
import { InvoiceTable } from '../components/invoice-table';
import { NeedsApiNotice } from '../components/needs-api-notice';
import { adminErrorText } from '../lib/error-text';
import { money } from '../lib/format';

const TABS: { value: AdminInvoiceStatus | 'ALL'; label: string }[] = [
  { value: 'OVERDUE', label: 'Overdue' },
  { value: 'DUE', label: 'Due' },
  { value: 'PAID', label: 'Paid' },
  { value: 'ALL', label: 'All' },
];

/** ADM-008 who owes what, and recording what came in. */
export function BillingPage() {
  const can = useAdminCan('billing.view');
  const list = useListParams({ filterKeys: ['status'] });
  const status = (list.filters.status ?? 'OVERDUE') as AdminInvoiceStatus | 'ALL';
  const summary = useBillingSummary();
  const invoices = useInvoices(status === 'ALL' ? {} : { status });
  const tenants = useAdminTenants();
  const suspended = (tenants.data ?? []).filter((t) => t.status === 'SUSPENDED').map((t) => t.id);

  if (!supports('adminBilling'))
    return (
      <Screen id="ADM-008" title="Billing">
        <NeedsApiNotice capability="adminBilling" text="The server has no billing yet." />
      </Screen>
    );
  if (!can)
    return <ForbiddenState title="Super admins only" description="Billing is for super admins." />;

  const s = summary.data;
  return (
    <Screen id="ADM-008" title="Billing">
      <div className="space-y-4">
        <PageHeader
          title="Billing"
          description="Monthly invoices per business. Unpaid past the grace days suspends the business when its subscription says so."
        />
        {s && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Monthly recurring"
              value={money(s.mrr, s.currency)}
              icon={RepeatIcon}
            />
            <StatCard label="Due" value={money(s.dueAmount, s.currency)} icon={CalendarClockIcon} />
            <StatCard
              label="Overdue"
              value={money(s.overdueAmount, s.currency)}
              hint={`${s.overdueTenants} business${s.overdueTenants === 1 ? '' : 'es'}`}
              icon={AlertTriangleIcon}
            />
            <StatCard
              label="Suspended"
              value={suspended.length}
              hint="Any reason"
              icon={BanknoteIcon}
            />
          </div>
        )}
        <Tabs
          value={status}
          onValueChange={(v) => list.setFilter('status', v === 'OVERDUE' ? null : v)}
        >
          <TabsList>
            {TABS.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Card>
          <CardContent className="pt-6">
            {invoices.isPending ? (
              <LoadingState />
            ) : invoices.isError ? (
              <ErrorState
                description={adminErrorText(invoices.error)}
                onRetry={() => void invoices.refetch()}
              />
            ) : (
              <InvoiceTable invoices={invoices.data} suspended={suspended} />
            )}
          </CardContent>
        </Card>
      </div>
    </Screen>
  );
}
