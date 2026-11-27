import type { AdminTenantDetail, AdminTenantStatusChange } from '@rbp/types';
import { Button, ConfirmDialog, Input, ResponsiveDialog, Textarea, toast } from '@rbp/ui';
import { tenantStatusChangeSchema, toFieldErrors } from '@rbp/validation';
import { CalendarPlusIcon, CirclePauseIcon, CirclePlayIcon } from 'lucide-react';
import { useState } from 'react';
import { NeedsApi } from '@/components/needs-api';
import { useAdminCan, useSetTenantStatus } from '../api/queries';
import { adminErrorText } from '../lib/error-text';
import { Field } from './field';

type Dialog = 'suspend' | 'extend' | 'activate' | null;

const DAY = 86_400_000;
const dateInput = (iso: string) => iso.slice(0, 10);
/** End of the picked day, UTC (dates are UTC everywhere). */
const endOfDay = (date: string) => (date ? `${date}T23:59:59.000Z` : '');

/** ADM-004 header actions: suspend, reactivate, convert a trial, extend a trial. */
export function StatusActions({ tenant }: { tenant: AdminTenantDetail }) {
  const setStatus = useSetTenantStatus(tenant.id);
  const can = useAdminCan('tenants.status');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const open = (d: Dialog) => {
    setReason('');
    const base = Math.max(Date.now(), tenant.trialEndsAt ? Date.parse(tenant.trialEndsAt) : 0);
    setDate(dateInput(new Date(base + 14 * DAY).toISOString()));
    setErrors({});
    setDialog(d);
  };

  const submit = (change: AdminTenantStatusChange, done: string) => {
    const parsed = tenantStatusChangeSchema.safeParse(change);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setStatus.mutate(parsed.data as AdminTenantStatusChange, {
      onSuccess: () => {
        toast.success(done);
        setDialog(null);
      },
      onError: (e) => toast.error(adminErrorText(e)),
    });
  };

  const s = tenant.status;
  if (!can) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {s === 'TRIAL' && (
        <NeedsApi capability="adminTenantStatus">
          <Button variant="outline" onClick={() => open('extend')}>
            <CalendarPlusIcon aria-hidden />
            Extend trial
          </Button>
        </NeedsApi>
      )}
      {s !== 'ACTIVE' && (
        <NeedsApi capability="adminTenantStatus">
          <Button variant="outline" onClick={() => open('activate')}>
            <CirclePlayIcon aria-hidden />
            {s === 'SUSPENDED' ? 'Reactivate' : 'Activate (end trial)'}
          </Button>
        </NeedsApi>
      )}
      {s !== 'SUSPENDED' && (
        <NeedsApi capability="adminTenantStatus">
          <Button variant="destructive" onClick={() => open('suspend')}>
            <CirclePauseIcon aria-hidden />
            Suspend
          </Button>
        </NeedsApi>
      )}

      <ResponsiveDialog
        open={dialog === 'suspend'}
        onOpenChange={(o) => !o && !setStatus.isPending && setDialog(null)}
        title={`Suspend ${tenant.name}?`}
        description="Everyone at this business is signed out and can't sign in until you reactivate it. Nothing is deleted."
        closeLabel="Close"
        footer={
          <Button
            variant="destructive"
            loading={setStatus.isPending}
            onClick={() => submit({ status: 'SUSPENDED', reason }, `${tenant.name} suspended`)}
          >
            Suspend
          </Button>
        }
      >
        <Field
          label="Reason"
          hint="Shown in the activity log and on the tenant list"
          error={errors.reason}
        >
          {(id) => (
            <Textarea
              id={id}
              rows={3}
              maxLength={200}
              value={reason}
              placeholder="e.g. Subscription unpaid since October"
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={dialog === 'extend'}
        onOpenChange={(o) => !o && !setStatus.isPending && setDialog(null)}
        title="Extend the trial"
        description={
          tenant.trialEndsAt
            ? `The trial currently ends on ${dateInput(tenant.trialEndsAt)}.`
            : 'This trial has no end date yet.'
        }
        closeLabel="Close"
        footer={
          <Button
            loading={setStatus.isPending}
            onClick={() =>
              submit({ status: 'TRIAL', trialEndsAt: endOfDay(date) }, `Trial extended to ${date}`)
            }
          >
            Extend
          </Button>
        }
      >
        <Field label="Trial ends on" error={errors.trialEndsAt}>
          {(id) => (
            <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          )}
        </Field>
      </ResponsiveDialog>

      <ConfirmDialog
        open={dialog === 'activate'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={s === 'SUSPENDED' ? `Reactivate ${tenant.name}?` : `Activate ${tenant.name}?`}
        description={
          s === 'SUSPENDED'
            ? 'Its staff can sign in again straight away.'
            : 'The trial ends and the business becomes a paying, active tenant.'
        }
        confirmLabel={s === 'SUSPENDED' ? 'Reactivate' : 'Activate'}
        cancelLabel="Cancel"
        loading={setStatus.isPending}
        onConfirm={() =>
          submit(
            { status: 'ACTIVE' },
            s === 'SUSPENDED' ? `${tenant.name} reactivated` : `${tenant.name} is now active`,
          )
        }
      />
    </div>
  );
}
