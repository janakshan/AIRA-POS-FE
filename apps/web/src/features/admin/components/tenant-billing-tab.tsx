import type { AdminTenantDetail } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingState,
  NumberInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  Switch,
  toast,
} from '@rbp/ui';
import { FilePlusIcon } from 'lucide-react';
import { useState } from 'react';
import {
  useAdminCan,
  useInvoices,
  useIssueInvoice,
  usePlans,
  useSetSubscription,
  useSubscription,
} from '../api/queries';
import { adminErrorText } from '../lib/error-text';
import { formatDate, money } from '../lib/format';
import { Field } from './field';
import { InvoiceTable } from './invoice-table';

/** ADM-004 Billing: the business's plan, how strict billing is, and its invoices. */
export function TenantBillingTab({ tenant: t }: { tenant: AdminTenantDetail }) {
  const can = useAdminCan('billing.manage');
  const sub = useSubscription(t.id);
  const plans = usePlans();
  const invoices = useInvoices({ tenantId: t.id });
  const save = useSetSubscription(t.id);
  const issue = useIssueInvoice(t.id);
  const [form, setForm] = useState<{
    planId: string;
    graceDays: number | null;
    autoSuspend: boolean;
  } | null>(null);

  if (sub.isPending || plans.isPending) return <LoadingState />;
  if (sub.isError)
    return (
      <ErrorState description={adminErrorText(sub.error)} onRetry={() => void sub.refetch()} />
    );
  const s = sub.data;
  const f = form ?? {
    planId: s?.planId ?? '',
    graceDays: s?.graceDays ?? 7,
    autoSuspend: s?.autoSuspend ?? true,
  };
  const changed =
    !!form &&
    (f.planId !== s?.planId || f.graceDays !== s?.graceDays || f.autoSuspend !== s?.autoSuspend);
  const newPlan = plans.data?.find((p) => p.id === f.planId);

  const submit = () =>
    save.mutate(
      { planId: f.planId, graceDays: f.graceDays ?? 7, autoSuspend: f.autoSuspend },
      {
        onSuccess: () => {
          toast.success('Billing saved');
          setForm(null);
        },
        onError: (e) => toast.error(adminErrorText(e)),
      },
    );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-2">
          <CardTitle className="mr-auto text-base">Subscription</CardTitle>
          {s?.custom && (
            <StatusBadge size="sm" tone="warning">
              Custom features or limits
            </StatusBadge>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {s ? (
            <p className="text-sm">
              <span className="font-medium">{s.planName}</span> ·{' '}
              {money(s.priceMonthly, s.currency)} / month · next invoice{' '}
              {formatDate(s.nextInvoiceAt)}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">No plan yet: pick one to start billing.</p>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label="Plan"
              hint={
                newPlan && newPlan.id !== s?.planId
                  ? `Sets features and limits to ${newPlan.name}'s`
                  : undefined
              }
            >
              {(id) => (
                <Select
                  value={f.planId}
                  disabled={!can}
                  onValueChange={(v) => setForm({ ...f, planId: v })}
                >
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue placeholder="Pick a plan" />
                  </SelectTrigger>
                  <SelectContent>
                    {(plans.data ?? [])
                      .filter((p) => p.isActive || p.id === s?.planId)
                      .map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name} · {money(p.priceMonthly, p.currency)}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <Field label="Grace days" hint="After the due date">
              {(id) => (
                <NumberInput
                  id={id}
                  min={0}
                  max={60}
                  disabled={!can}
                  value={f.graceDays}
                  onChange={(v) => setForm({ ...f, graceDays: v })}
                />
              )}
            </Field>
            <label className="flex items-center gap-3 self-end pb-2 text-sm">
              <Switch
                checked={f.autoSuspend}
                disabled={!can}
                onCheckedChange={(v) => setForm({ ...f, autoSuspend: v })}
              />
              Suspend when unpaid
            </label>
          </div>
          {can && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={!s}
                loading={issue.isPending}
                onClick={() =>
                  issue.mutate(undefined, {
                    onSuccess: (inv) => toast.success(`${inv.number} issued`),
                    onError: (e) => toast.error(adminErrorText(e)),
                  })
                }
              >
                <FilePlusIcon aria-hidden />
                Issue invoice now
              </Button>
              <Button disabled={!changed || !f.planId} loading={save.isPending} onClick={submit}>
                Save billing
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoices</CardTitle>
        </CardHeader>
        <CardContent>
          {invoices.isPending ? (
            <LoadingState />
          ) : invoices.isError ? (
            <ErrorState
              description={adminErrorText(invoices.error)}
              onRetry={() => void invoices.refetch()}
            />
          ) : (
            <InvoiceTable
              invoices={invoices.data}
              showTenant={false}
              suspended={t.status === 'SUSPENDED' ? [t.id] : []}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
