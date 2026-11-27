import type { AdminFeatureCode, AdminPlan, AdminPlanInput, Money } from '@rbp/types';
import { ADMIN_FEATURE_CODES } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  ErrorState,
  ForbiddenState,
  Input,
  LoadingState,
  MoneyInput,
  NumberInput,
  PageHeader,
  ResponsiveDialog,
  StatusBadge,
  Switch,
  toast,
} from '@rbp/ui';
import { adminPlanSchema, toFieldErrors } from '@rbp/validation';
import { PencilIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { Screen } from '@/components/screen';
import { supports } from '@/lib/integration';
import { useAdminCan, usePlans, useSavePlan } from '../api/queries';
import { Field } from '../components/field';
import { NeedsApiNotice } from '../components/needs-api-notice';
import { FEATURE_LABELS } from '../lib/draft';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { money } from '../lib/format';

interface Form {
  id?: string;
  name: string;
  price: Money | null;
  features: AdminFeatureCode[];
  limits: { locations: number | null; devices: number | null; users: number | null };
  isActive: boolean;
}

const fromPlan = (p?: AdminPlan): Form => ({
  ...(p ? { id: p.id } : {}),
  name: p?.name ?? '',
  price: { amount: p?.priceMonthly ?? 0, currency: 'LKR' },
  features: (p?.features ?? ['POS_RETAIL']).filter((f): f is AdminFeatureCode =>
    (ADMIN_FEATURE_CODES as string[]).includes(f),
  ),
  limits: {
    locations: p?.limits.locations ?? 1,
    devices: p?.limits.devices ?? 2,
    users: p?.limits.users ?? 5,
  },
  isActive: p?.isActive ?? true,
});

/** ADM-009 what businesses can buy. Assigning a plan sets the business's features and limits. */
export function PlansPage() {
  const can = useAdminCan('billing.manage');
  const plans = usePlans();
  const save = useSavePlan();
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!supports('adminBilling'))
    return (
      <Screen id="ADM-009" title="Plans">
        <NeedsApiNotice capability="adminBilling" text="The server has no plans yet." />
      </Screen>
    );
  if (!can)
    return <ForbiddenState title="Super admins only" description="Plans are for super admins." />;
  if (plans.isPending) return <LoadingState />;
  if (plans.isError)
    return (
      <ErrorState description={adminErrorText(plans.error)} onRetry={() => void plans.refetch()} />
    );

  const submit = () => {
    if (!form) return;
    const input = {
      name: form.name,
      priceMonthly: form.price?.amount ?? Number.NaN,
      currency: 'LKR',
      features: form.features,
      limits: {
        locations: form.limits.locations ?? Number.NaN,
        devices: form.limits.devices ?? Number.NaN,
        users: form.limits.users ?? Number.NaN,
      },
      isActive: form.isActive,
    };
    const parsed = adminPlanSchema.safeParse(input);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    save.mutate(
      { ...(form.id ? { id: form.id } : {}), input: parsed.data as AdminPlanInput },
      {
        onSuccess: (p) => {
          toast.success(`${p.name} saved`);
          setForm(null);
        },
        onError: (e) => {
          setErrors(serverFieldErrors(e));
          toast.error(adminErrorText(e));
        },
      },
    );
  };

  return (
    <Screen id="ADM-009" title="Plans">
      <div className="space-y-4">
        <PageHeader
          title="Plans"
          description="A price changes the next invoices. Businesses keep their features until a plan is assigned again."
          actions={
            <Button
              onClick={() => {
                setErrors({});
                setForm(fromPlan());
              }}
            >
              <PlusIcon aria-hidden />
              New plan
            </Button>
          }
        />
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {plans.data.map((p) => (
            <Card key={p.id}>
              <CardHeader className="flex flex-row items-start gap-2">
                <div className="mr-auto">
                  <CardTitle className="text-base">{p.name}</CardTitle>
                  <p className="text-2xl font-semibold tabular-nums">
                    {money(p.priceMonthly, p.currency)}
                    <span className="text-sm font-normal text-muted-foreground"> / month</span>
                  </p>
                </div>
                {!p.isActive && (
                  <StatusBadge size="sm" tone="neutral">
                    Not on sale
                  </StatusBadge>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Edit ${p.name}`}
                  onClick={() => {
                    setErrors({});
                    setForm(fromPlan(p));
                  }}
                >
                  <PencilIcon aria-hidden />
                </Button>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p className="text-muted-foreground">
                  {p.limits.locations} locations · {p.limits.devices} devices · {p.limits.users}{' '}
                  users
                </p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {p.features.map((f) => (
                    <li key={f}>{FEATURE_LABELS[f as AdminFeatureCode] ?? f}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <ResponsiveDialog
        open={!!form}
        onOpenChange={(o) => !o && !save.isPending && setForm(null)}
        title={form?.id ? `Edit ${form.name}` : 'New plan'}
        closeLabel="Close"
        size="lg"
        footer={
          <Button loading={save.isPending} onClick={submit}>
            Save plan
          </Button>
        }
      >
        {form && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name}>
              {(id) => (
                <Input
                  id={id}
                  maxLength={40}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              )}
            </Field>
            <Field label="Price per month" error={errors.priceMonthly}>
              {(id) => (
                <MoneyInput
                  id={id}
                  currency="LKR"
                  symbol="Rs."
                  value={form.price}
                  onChange={(v) => setForm({ ...form, price: v })}
                />
              )}
            </Field>
            {(['locations', 'devices', 'users'] as const).map((k) => (
              <Field key={k} label={`Max ${k}`} error={errors[`limits.${k}`]}>
                {(id) => (
                  <NumberInput
                    id={id}
                    min={1}
                    max={1000}
                    value={form.limits[k]}
                    onChange={(v) => setForm({ ...form, limits: { ...form.limits, [k]: v } })}
                  />
                )}
              </Field>
            ))}
            <label className="flex items-center gap-3 self-end text-sm">
              <Switch
                checked={form.isActive}
                onCheckedChange={(v) => setForm({ ...form, isActive: v })}
              />
              On sale
            </label>
            <div className="space-y-1.5 sm:col-span-2">
              <p className="text-sm font-medium">Features</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {ADMIN_FEATURE_CODES.map((f) => (
                  <label key={f} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.features.includes(f)}
                      onCheckedChange={(on) =>
                        setForm({
                          ...form,
                          features: on
                            ? ADMIN_FEATURE_CODES.filter(
                                (x) => x === f || form.features.includes(x),
                              )
                            : form.features.filter((x) => x !== f),
                        })
                      }
                    />
                    {FEATURE_LABELS[f]}
                  </label>
                ))}
              </div>
              {errors.features && (
                <p className="text-xs text-status-danger-fg" role="alert">
                  {errors.features}
                </p>
              )}
            </div>
          </div>
        )}
      </ResponsiveDialog>
    </Screen>
  );
}
