import type { AdminFeatureCode, AdminPlan } from '@rbp/types';
import { ADMIN_FEATURE_CODES } from '@rbp/types';
import {
  Checkbox,
  NumberInput,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  Switch,
} from '@rbp/ui';
import { NeedsApiNotice } from './needs-api-notice';
import { Field } from './field';
import { isCustomPlan, type TenantDraft } from '../lib/draft';
import { money } from '../lib/format';

const NO_PLAN = '__none__';

/**
 * ADM-002 step 2, top half: which plan the business buys and how billing starts. Picking a plan
 * fills in its features and limits (still editable below: then the subscription is "Custom").
 */
export function PlanPicker({
  d,
  edit,
  plans,
  available,
  errors,
}: {
  d: TenantDraft;
  edit: (d: TenantDraft) => void;
  plans: AdminPlan[] | undefined;
  /** Billing is served and this admin may see it. */
  available: 'yes' | 'needs-api' | 'no-permission';
  errors: Record<string, string>;
}) {
  const p = d.plan;
  const plan = plans?.find((x) => x.id === p.planId);
  const trial = d.business.status === 'TRIAL';
  const setPlan = (patch: Partial<TenantDraft['plan']>) => edit({ ...d, plan: { ...p, ...patch } });

  const pick = (planId: string) => {
    const chosen = plans?.find((x) => x.id === planId);
    if (!chosen) {
      edit({ ...d, plan: { ...p, planId: '' } });
      return;
    }
    edit({
      ...d,
      plan: { ...p, planId: chosen.id },
      features: ADMIN_FEATURE_CODES.filter((f) =>
        chosen.features.includes(f),
      ) as AdminFeatureCode[],
      limits: { ...chosen.limits },
    });
  };

  const start = (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">Start as</p>
      <RadioGroup
        value={d.business.status}
        onValueChange={(v) =>
          edit({
            ...d,
            business: { ...d.business, status: v as 'ACTIVE' | 'TRIAL' },
            plan: { ...p, issueFirstInvoice: v === 'ACTIVE' ? p.issueFirstInvoice : false },
          })
        }
        className="flex flex-wrap gap-4"
      >
        <label className="flex items-center gap-2 text-sm">
          <RadioGroupItem value="TRIAL" /> Free trial
        </label>
        <label className="flex items-center gap-2 text-sm">
          <RadioGroupItem value="ACTIVE" /> Paid from today
        </label>
      </RadioGroup>
    </div>
  );

  if (available !== 'yes')
    return (
      <div className="space-y-3 rounded-md border p-4">
        {available === 'needs-api' ? (
          <NeedsApiNotice
            capability="adminBilling"
            text="The server has no plans or billing yet: set features and limits below."
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Only super admins assign plans. A super admin can add one later on the tenant&apos;s
            Billing tab.
          </p>
        )}
        {start}
        {trial && <p className="text-xs text-muted-foreground">The trial lasts 14 days.</p>}
      </div>
    );

  return (
    <div className="space-y-4 rounded-md border p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Plan"
          hint={
            plan
              ? `${money(plan.priceMonthly, plan.currency)} / month · ${plan.limits.locations} locations, ${plan.limits.devices} devices, ${plan.limits.users} users`
              : 'No billing: set features and limits by hand'
          }
          error={errors['subscription.planId']}
        >
          {(id) => (
            <Select value={p.planId || NO_PLAN} onValueChange={(v) => pick(v === NO_PLAN ? '' : v)}>
              <SelectTrigger id={id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PLAN}>No plan (custom, not billed)</SelectItem>
                {(plans ?? [])
                  .filter((x) => x.isActive)
                  .map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name} · {money(x.priceMonthly, x.currency)} / month
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <div className="flex items-end">
          {plan && isCustomPlan(d, plan) && (
            <StatusBadge tone="warning" title="Features or limits differ from the plan's">
              Custom features or limits
            </StatusBadge>
          )}
        </div>
        {start}
        {trial ? (
          plan ? (
            <Field
              label="Trial length (days)"
              hint="When it ends the business becomes active and gets its first invoice"
              error={errors['subscription.trialDays']}
            >
              {(id) => (
                <NumberInput
                  id={id}
                  min={1}
                  max={90}
                  value={p.trialDays}
                  onChange={(v) => setPlan({ trialDays: v })}
                />
              )}
            </Field>
          ) : (
            <p className="self-end text-xs text-muted-foreground">
              The trial lasts 14 days. Without a plan nothing is invoiced when it ends.
            </p>
          )
        ) : (
          plan && (
            <label className="flex items-center gap-2 self-end text-sm">
              <Checkbox
                checked={p.issueFirstInvoice}
                onCheckedChange={(on) => setPlan({ issueFirstInvoice: on === true })}
              />
              Invoice the first month now (otherwise in 30 days)
            </label>
          )
        )}
        {plan && (
          <>
            <Field
              label="Grace days"
              hint="After an invoice's due date"
              error={errors['subscription.graceDays']}
            >
              {(id) => (
                <NumberInput
                  id={id}
                  min={0}
                  max={60}
                  value={p.graceDays}
                  onChange={(v) => setPlan({ graceDays: v })}
                />
              )}
            </Field>
            <label className="flex items-center gap-3 self-end pb-2 text-sm">
              <Switch
                checked={p.autoSuspend}
                onCheckedChange={(v) => setPlan({ autoSuspend: v })}
              />
              Suspend when unpaid after the grace days
            </label>
          </>
        )}
      </div>
    </div>
  );
}
