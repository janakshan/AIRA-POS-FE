import type { AdminPlan, CreateTenantResult, DeviceType, LanguageCode } from '@rbp/types';
import { ADMIN_FEATURE_CODES } from '@rbp/types';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Checkbox,
  Input,
  NumberInput,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  toast,
} from '@rbp/ui';
import { cn } from '@rbp/utils';
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Screen } from '@/components/screen';
import { useAdminCan, useCreateTenant, usePlans } from '../api/queries';
import { PlanPicker } from '../components/plan-picker';
import { supports } from '@/lib/integration';
import { Field } from '../components/field';
import { LocationFields } from '../components/location-fields';
import {
  DEVICE_TYPES,
  emptyDraft,
  errorsForStep,
  FEATURE_LABELS,
  FEATURE_PRESETS,
  isCustomPlan,
  LANGUAGE_LABELS,
  parseDraft,
  splitNames,
  STEPS,
  stepOf,
  type TenantDraft,
} from '../lib/draft';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { money } from '../lib/format';

const LANGS: LanguageCode[] = ['en', 'ta', 'si'];
const REVIEW = STEPS.length - 1;
const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

type Errors = Record<string, string>;
type Patch<K extends keyof TenantDraft> = (patch: Partial<TenantDraft[K]>) => void;

/** ADM-002 onboard a tenant: business → plan → location → owner → tables/devices → review. */
export function TenantCreatePage() {
  const navigate = useNavigate();
  const create = useCreateTenant();
  const plans = usePlans();
  const canPlans = useAdminCan('billing.view');
  const planAccess = !supports('adminBilling') ? 'needs-api' : canPlans ? 'yes' : 'no-permission';
  const [draft, setDraft] = useState<TenantDraft>(emptyDraft);
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [checked, setChecked] = useState<CreateTenantResult | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const edit = (next: TenantDraft) => {
    setDraft(next);
    // Any change makes an earlier dry run stale.
    setChecked(null);
  };
  const patch =
    <K extends 'business' | 'limits' | 'location' | 'owner'>(key: K): Patch<K> =>
    (p) =>
      edit({ ...draft, [key]: { ...draft[key], ...p } });

  /** Validate the current step (or everything) and jump to the first step with an error. */
  const validate = (upTo: number) => {
    const r = parseDraft(draft);
    const all = r.ok ? {} : r.errors;
    const relevant = Object.fromEntries(Object.entries(all).filter(([k]) => stepOf(k) <= upTo));
    setErrors(relevant);
    const first = Object.keys(relevant)[0];
    if (first) {
      setStep(stepOf(first));
      return null;
    }
    return r.ok ? r.input : null;
  };

  const next = () => {
    if (step === REVIEW) return;
    const r = parseDraft(draft);
    const stepErrors = r.ok ? {} : errorsForStep(r.errors, step);
    setErrors(stepErrors);
    if (Object.keys(stepErrors).length === 0) setStep(step + 1);
  };

  const submit = (dryRun: boolean) => {
    const input = validate(REVIEW);
    if (!input) return;
    setServerError(null);
    create.mutate(
      { input, dryRun },
      {
        onSuccess: (result) => {
          if (result.dryRun) {
            setChecked(result);
            toast.success('Dry run passed — nothing was written.');
            return;
          }
          toast.success(`Tenant ${result.tenant.code || result.tenant.name} created`);
          void navigate('/admin/tenants/new/done', { replace: true, state: { result } });
        },
        onError: (error) => {
          const fe = serverFieldErrors(error);
          setErrors(fe);
          setServerError(adminErrorText(error));
          const first = Object.keys(fe)[0];
          if (first) setStep(stepOf(first));
        },
      },
    );
  };

  const stepErrors = errorsForStep(errors, step);

  return (
    <Screen id="ADM-002" title="New tenant">
      <div className="space-y-4">
        <PageHeader
          eyebrow={
            <Link to="/admin/tenants" className="text-sm text-muted-foreground hover:underline">
              ← Tenants
            </Link>
          }
          title="New tenant"
          description="Creates the business, its first location, built-in roles, the owner login and PIN, reasons, payment methods, tables and devices in one transaction."
        />

        <ol className="flex flex-wrap gap-2" aria-label="Steps">
          {STEPS.map((s, i) => {
            const hasError = Object.keys(errors).some((k) => stepOf(k) === i);
            return (
              <li key={s.title}>
                <button
                  type="button"
                  onClick={() => setStep(i)}
                  aria-current={i === step ? 'step' : undefined}
                  className={cn(
                    'flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm focus-ring',
                    i === step
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-card hover:bg-accent',
                    hasError && i !== step && 'border-destructive text-status-danger-fg',
                  )}
                >
                  <span className="font-mono text-xs">{i + 1}</span>
                  {s.title}
                </button>
              </li>
            );
          })}
        </ol>

        <Card>
          <CardContent className="pt-6">
            {step === 0 && <BusinessStep d={draft} set={patch('business')} errors={stepErrors} />}
            {step === 1 && (
              <PlanStep
                d={draft}
                edit={edit}
                setLimits={patch('limits')}
                errors={stepErrors}
                plans={plans.data}
                available={planAccess}
              />
            )}
            {step === 2 && (
              <LocationFields value={draft.location} set={patch('location')} errors={stepErrors} />
            )}
            {step === 3 && <OwnerStep d={draft} set={patch('owner')} errors={stepErrors} />}
            {step === 4 && <SetupStep d={draft} edit={edit} errors={stepErrors} />}
            {step === REVIEW && (
              <ReviewStep
                d={draft}
                checked={checked}
                errors={errors}
                onEdit={setStep}
                plans={plans.data}
              />
            )}
          </CardContent>
        </Card>

        {serverError && (
          <Alert tone="danger" title="The server refused the tenant">
            {serverError}
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>
            <ArrowLeftIcon aria-hidden />
            Back
          </Button>
          <div className="ml-auto flex flex-wrap gap-2">
            {step < REVIEW ? (
              <Button onClick={next}>
                Next
                <ArrowRightIcon aria-hidden />
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  loading={create.isPending && create.variables?.dryRun === true}
                  disabled={create.isPending}
                  onClick={() => submit(true)}
                >
                  Validate (dry run)
                </Button>
                <Button
                  loading={create.isPending && create.variables?.dryRun === false}
                  disabled={create.isPending}
                  onClick={() => submit(false)}
                >
                  <CheckIcon aria-hidden />
                  Create tenant
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </Screen>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
}

function BusinessStep({
  d,
  set,
  errors,
}: {
  d: TenantDraft;
  set: Patch<'business'>;
  errors: Errors;
}) {
  const b = d.business;
  return (
    <Grid>
      <Field label="Business name" error={errors['business.name']} wide>
        {(id) => (
          <Input
            id={id}
            value={b.name}
            maxLength={120}
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
      </Field>
      <Field
        label="Tenant code"
        hint="T### — leave empty for the next free code"
        error={errors['business.code']}
      >
        {(id) => (
          <Input
            id={id}
            value={b.code}
            placeholder="T003"
            className="uppercase"
            onChange={(e) => set({ code: e.target.value.toUpperCase() })}
          />
        )}
      </Field>
      <Field
        label="Logo text"
        hint="1–3 characters, shown in the menu"
        error={errors['business.logoText']}
      >
        {(id) => (
          <Input
            id={id}
            value={b.logoText}
            maxLength={3}
            onChange={(e) => set({ logoText: e.target.value })}
          />
        )}
      </Field>
      <Field
        label="Tagline"
        hint="Receipt line under the name"
        error={errors['business.tagline']}
        wide
      >
        {(id) => (
          <Input
            id={id}
            value={b.tagline}
            maxLength={60}
            onChange={(e) => set({ tagline: e.target.value })}
          />
        )}
      </Field>
      <Field label="Phone" error={errors['business.phone']}>
        {(id) => <Input id={id} value={b.phone} onChange={(e) => set({ phone: e.target.value })} />}
      </Field>
      <Field label="Tax registration no." error={errors['business.taxRegNo']}>
        {(id) => (
          <Input id={id} value={b.taxRegNo} onChange={(e) => set({ taxRegNo: e.target.value })} />
        )}
      </Field>
      <Field label="Currency" error={errors['business.currency']}>
        {(id) => (
          <Input
            id={id}
            value={b.currency}
            maxLength={3}
            className="uppercase"
            onChange={(e) => set({ currency: e.target.value.toUpperCase() })}
          />
        )}
      </Field>
      <Field label="Timezone" error={errors['business.timezone']}>
        {(id) => (
          <Input id={id} value={b.timezone} onChange={(e) => set({ timezone: e.target.value })} />
        )}
      </Field>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">Languages</p>
        <div className="flex flex-wrap gap-4">
          {LANGS.map((l) => (
            <label key={l} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={b.languages.includes(l)}
                onCheckedChange={(on) =>
                  set({
                    languages: on ? [...b.languages, l] : b.languages.filter((x) => x !== l),
                  })
                }
              />
              {LANGUAGE_LABELS[l]}
            </label>
          ))}
        </div>
        {errors['business.languages'] && (
          <p className="text-xs text-status-danger-fg" role="alert">
            {errors['business.languages']}
          </p>
        )}
      </div>
      <Field label="Default language" error={errors['business.defaultLanguage']}>
        {(id) => (
          <Select
            value={b.defaultLanguage}
            onValueChange={(v) => set({ defaultLanguage: v as LanguageCode })}
          >
            <SelectTrigger id={id} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LANGS.map((l) => (
                <SelectItem key={l} value={l}>
                  {LANGUAGE_LABELS[l]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </Field>
      <label className="flex items-center gap-3 self-end text-sm">
        <Switch checked={b.sharedTables} onCheckedChange={(v) => set({ sharedTables: v })} />
        Allow more than one open bill per table
      </label>
    </Grid>
  );
}

function PlanStep({
  d,
  edit,
  setLimits,
  errors,
  plans,
  available,
}: {
  d: TenantDraft;
  edit: (d: TenantDraft) => void;
  setLimits: Patch<'limits'>;
  errors: Errors;
  plans: AdminPlan[] | undefined;
  available: 'yes' | 'needs-api' | 'no-permission';
}) {
  return (
    <div className="space-y-6">
      <PlanPicker d={d} edit={edit} plans={plans} available={available} errors={errors} />
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">Features</p>
          <span className="text-xs text-muted-foreground">Presets:</span>
          {FEATURE_PRESETS.map((p) => (
            <Button
              key={p.label}
              variant="outline"
              size="sm"
              onClick={() => edit({ ...d, features: [...p.features] })}
            >
              {p.label}
            </Button>
          ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {ADMIN_FEATURE_CODES.map((f) => (
            <label
              key={f}
              className="flex items-center gap-3 rounded-md border bg-card px-3 py-2 text-sm"
            >
              <Checkbox
                checked={d.features.includes(f)}
                onCheckedChange={(on) =>
                  edit({
                    ...d,
                    features: on
                      ? ADMIN_FEATURE_CODES.filter((x) => x === f || d.features.includes(x))
                      : d.features.filter((x) => x !== f),
                  })
                }
              />
              <span className="flex-1">{FEATURE_LABELS[f]}</span>
              <code className="font-mono text-[10px] text-muted-foreground">{f}</code>
            </label>
          ))}
        </div>
        {errors.features && (
          <p className="text-xs text-status-danger-fg" role="alert">
            {errors.features}
          </p>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {(['locations', 'devices', 'users'] as const).map((k) => (
          <Field key={k} label={`Max ${k}`} error={errors[`limits.${k}`]}>
            {(id) => (
              <NumberInput
                id={id}
                value={d.limits[k]}
                min={1}
                max={1000}
                onChange={(v) => setLimits({ [k]: v })}
              />
            )}
          </Field>
        ))}
      </div>
    </div>
  );
}

function OwnerStep({ d, set, errors }: { d: TenantDraft; set: Patch<'owner'>; errors: Errors }) {
  const o = d.owner;
  return (
    <Grid>
      <Field label="Owner name" error={errors['owner.name']}>
        {(id) => <Input id={id} value={o.name} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <Field label="Email (login)" error={errors['owner.email']}>
        {(id) => (
          <Input
            id={id}
            type="email"
            autoComplete="off"
            value={o.email}
            onChange={(e) => set({ email: e.target.value })}
          />
        )}
      </Field>
      <Field
        label="Password"
        hint="Leave empty to have one generated (shown once). Ignored if this email already has a login."
        error={errors['owner.password']}
      >
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="new-password"
            value={o.password}
            onChange={(e) => set({ password: e.target.value })}
          />
        )}
      </Field>
      <Field
        label="Approval PIN"
        hint="4–6 digits, for approvals on the till"
        error={errors['owner.pin']}
      >
        {(id) => (
          <Input
            id={id}
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={o.pin}
            onChange={(e) => set({ pin: e.target.value.replace(/\D/g, '') })}
          />
        )}
      </Field>
      <Field label="Phone" error={errors['owner.phone']}>
        {(id) => <Input id={id} value={o.phone} onChange={(e) => set({ phone: e.target.value })} />}
      </Field>
    </Grid>
  );
}

function SetupStep({
  d,
  edit,
  errors,
}: {
  d: TenantDraft;
  edit: (d: TenantDraft) => void;
  errors: Errors;
}) {
  const setTable = (i: number, p: Partial<TenantDraft['tables'][number]>) =>
    edit({ ...d, tables: d.tables.map((t, j) => (j === i ? { ...t, ...p } : t)) });
  const setDevice = (i: number, p: Partial<TenantDraft['devices'][number]>) =>
    edit({ ...d, devices: d.devices.map((x, j) => (j === i ? { ...x, ...p } : x)) });

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="font-medium">Tables</h2>
          <span className="text-xs text-muted-foreground">
            Tables have no other API yet — add them here.
          </span>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={() =>
              edit({ ...d, tables: [...d.tables, { area: 'Main Hall', names: '', seats: 4 }] })
            }
          >
            <PlusIcon aria-hidden />
            Add area
          </Button>
        </div>
        {d.tables.length === 0 && (
          <p className="text-sm text-muted-foreground">No tables (fine for retail).</p>
        )}
        {d.tables.map((t, i) => (
          <div
            key={i}
            className="grid items-start gap-3 rounded-md border p-3 sm:grid-cols-[1fr_2fr_7rem_auto]"
          >
            <Field label="Area" error={errors[`tables.${i}.area`]}>
              {(id) => (
                <Input
                  id={id}
                  value={t.area}
                  onChange={(e) => setTable(i, { area: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Table names"
              hint={`${splitNames(t.names).length} tables, comma separated`}
              error={errors[`tables.${i}.names`]}
            >
              {(id) => (
                <Input
                  id={id}
                  value={t.names}
                  placeholder="T1, T2, T3"
                  onChange={(e) => setTable(i, { names: e.target.value })}
                />
              )}
            </Field>
            <Field label="Seats" error={errors[`tables.${i}.seats`]}>
              {(id) => (
                <NumberInput
                  id={id}
                  value={t.seats}
                  min={1}
                  max={100}
                  stepper={false}
                  onChange={(v) => setTable(i, { seats: v })}
                />
              )}
            </Field>
            <Button
              variant="ghost"
              size="icon"
              className="sm:mt-6"
              aria-label={`Remove area ${t.area}`}
              onClick={() => edit({ ...d, tables: d.tables.filter((_, j) => j !== i) })}
            >
              <Trash2Icon aria-hidden />
            </Button>
          </div>
        ))}
        {errors.tables && (
          <p className="text-xs text-status-danger-fg" role="alert">
            {errors.tables}
          </p>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="font-medium">Devices</h2>
          <span className="text-xs text-muted-foreground">
            Each gets a 6-digit activation code. Limit: {d.limits.devices ?? '—'}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={() =>
              edit({
                ...d,
                devices: [
                  ...d.devices,
                  { name: `POS Terminal ${d.devices.length + 1}`, type: 'POS_TERMINAL' },
                ],
              })
            }
          >
            <PlusIcon aria-hidden />
            Add device
          </Button>
        </div>
        {d.devices.map((x, i) => (
          <div
            key={i}
            className="grid items-start gap-3 rounded-md border p-3 sm:grid-cols-[2fr_1fr_auto]"
          >
            <Field label="Device name" error={errors[`devices.${i}.name`]}>
              {(id) => (
                <Input
                  id={id}
                  value={x.name}
                  onChange={(e) => setDevice(i, { name: e.target.value })}
                />
              )}
            </Field>
            <Field label="Type" error={errors[`devices.${i}.type`]}>
              {(id) => (
                <Select
                  value={x.type}
                  onValueChange={(v) => setDevice(i, { type: v as DeviceType })}
                >
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DEVICE_TYPES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <Button
              variant="ghost"
              size="icon"
              className="sm:mt-6"
              aria-label={`Remove device ${x.name}`}
              onClick={() => edit({ ...d, devices: d.devices.filter((_, j) => j !== i) })}
            >
              <Trash2Icon aria-hidden />
            </Button>
          </div>
        ))}
        {errors.devices && (
          <p className="text-xs text-status-danger-fg" role="alert">
            {errors.devices}
          </p>
        )}
      </section>
    </div>
  );
}

function ReviewStep({
  d,
  checked,
  errors,
  onEdit,
  plans,
}: {
  plans: AdminPlan[] | undefined;
  d: TenantDraft;
  checked: CreateTenantResult | null;
  errors: Errors;
  onEdit: (step: number) => void;
}) {
  const pct = (bps: number | null) => (bps === null ? '—' : `${bps / 100}%`);
  const tableCount = d.tables.reduce((n, t) => n + splitNames(t.names).length, 0);
  const plan = plans?.find((p) => p.id === d.plan.planId);
  const sections: { step: number; rows: [string, ReactNode][] }[] = [
    {
      step: 0,
      rows: [
        ['Business', `${d.business.name || '—'} (${d.business.code || 'next free code'})`],
        ['Logo text', d.business.logoText || '—'],
        [
          'Languages',
          `${d.business.languages.map((l) => LANGUAGE_LABELS[l]).join(', ')} (default ${LANGUAGE_LABELS[d.business.defaultLanguage]})`,
        ],
        ['Currency / timezone', `${d.business.currency} · ${d.business.timezone}`],
      ],
    },
    {
      step: 1,
      rows: [
        [
          'Plan',
          plan
            ? `${plan.name} · ${money(plan.priceMonthly, plan.currency)} / month${isCustomPlan(d, plan) ? ' (custom features or limits)' : ''}`
            : 'No plan (not billed)',
        ],
        [
          'Start',
          d.business.status === 'TRIAL'
            ? `Free trial, ${plan ? (d.plan.trialDays ?? '—') : 14} days${plan ? ', then invoiced monthly' : ''}`
            : plan
              ? `Paid from today${d.plan.issueFirstInvoice ? ', first invoice now' : ', first invoice in 30 days'}`
              : 'Active',
        ],
        ...(plan
          ? ([
              [
                'If unpaid',
                d.plan.autoSuspend
                  ? `Suspended ${d.plan.graceDays ?? '—'} days after the due date`
                  : 'Never suspended automatically',
              ],
            ] as [string, ReactNode][])
          : []),
        ['Features', d.features.map((f) => FEATURE_LABELS[f]).join(', ') || '—'],
        [
          'Limits',
          `${d.limits.locations ?? '—'} locations · ${d.limits.devices ?? '—'} devices · ${d.limits.users ?? '—'} users`,
        ],
      ],
    },
    {
      step: 2,
      rows: [
        ['Location', `${d.location.name || '—'} (${d.location.code}, ${title(d.location.type)})`],
        [
          'Charges',
          `Service ${pct(d.location.serviceChargeBps)} · ${d.location.taxLabel} ${pct(d.location.taxRateBps)}`,
        ],
      ],
    },
    {
      step: 3,
      rows: [
        ['Owner', `${d.owner.name || '—'} <${d.owner.email || '—'}>`],
        ['Password', d.owner.password ? 'Set by you' : 'Generated by the server (shown once)'],
      ],
    },
    {
      step: 4,
      rows: [
        ['Tables', tableCount ? `${tableCount} in ${d.tables.length} area(s)` : 'None'],
        ['Devices', d.devices.length ? d.devices.map((x) => x.name).join(', ') : 'None'],
      ],
    },
  ];

  return (
    <div className="space-y-4">
      {Object.keys(errors).length > 0 && (
        <Alert tone="danger" title="Fix these first">
          <ul className="list-disc pl-5">
            {Object.entries(errors).map(([k, m]) => (
              <li key={k}>
                <button type="button" className="underline" onClick={() => onEdit(stepOf(k))}>
                  {STEPS[stepOf(k)]?.title}
                </button>
                : {m}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {checked && (
        <Alert tone="success" title="Dry run passed">
          The server checked everything and wrote nothing. Create the tenant when ready
          {checked.tenant.code ? ` — it will get code ${checked.tenant.code}.` : '.'}
        </Alert>
      )}
      <dl className="divide-y rounded-md border">
        {sections.map((s) =>
          s.rows.map(([label, value], i) => (
            <div
              key={`${s.step}-${label}`}
              className="grid gap-1 px-4 py-2.5 sm:grid-cols-[12rem_1fr_auto]"
            >
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="text-sm">{value}</dd>
              {i === 0 ? (
                <Button variant="link" size="sm" onClick={() => onEdit(s.step)}>
                  Edit
                </Button>
              ) : (
                <span />
              )}
            </div>
          )),
        )}
      </dl>
    </div>
  );
}
