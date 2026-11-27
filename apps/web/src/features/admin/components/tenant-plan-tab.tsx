import type { AdminFeatureCode, AdminLimits, AdminTenantDetail } from '@rbp/types';
import { ADMIN_FEATURE_CODES } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  NumberInput,
  toast,
} from '@rbp/ui';
import { tenantFeaturesSchema, tenantLimitsSchema, toFieldErrors } from '@rbp/validation';
import { useState } from 'react';
import { NeedsApi } from '@/components/needs-api';
import { useAdminCan, useSetTenantFeatures, useSetTenantLimits } from '../api/queries';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { FEATURE_LABELS, FEATURE_PRESETS } from '../lib/draft';
import { Field } from './field';

const LIMIT_KEYS = ['locations', 'devices', 'users'] as const;
const isAdminFeature = (f: string): f is AdminFeatureCode =>
  (ADMIN_FEATURE_CODES as string[]).includes(f);

/** ADM-004 Plan: what the tenant has bought (features) and how much of it (limits). */
export function TenantPlanTab({ tenant }: { tenant: AdminTenantDetail }) {
  const saveFeatures = useSetTenantFeatures(tenant.id);
  const saveLimits = useSetTenantLimits(tenant.id);
  const can = useAdminCan('tenants.plan');
  const [features, setFeatures] = useState<AdminFeatureCode[]>(() =>
    tenant.features.filter(isAdminFeature),
  );
  const [limits, setLimits] = useState<Record<keyof AdminLimits, number | null>>(() => ({
    locations: tenant.limits.locations ?? null,
    devices: tenant.limits.devices ?? null,
    users: tenant.limits.users ?? null,
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const other = tenant.features.filter((f) => !isAdminFeature(f));

  const featuresChanged =
    features.length !== tenant.features.filter(isAdminFeature).length ||
    features.some((f) => !tenant.features.includes(f));
  const limitsChanged = LIMIT_KEYS.some((k) => limits[k] !== (tenant.limits[k] ?? null));

  const submitFeatures = () => {
    const parsed = tenantFeaturesSchema.safeParse({ features });
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    saveFeatures.mutate(parsed.data.features, {
      onSuccess: () => toast.success('Features saved'),
      onError: (e) => toast.error(adminErrorText(e)),
    });
  };

  const submitLimits = () => {
    const parsed = tenantLimitsSchema.safeParse({
      locations: limits.locations ?? Number.NaN,
      devices: limits.devices ?? Number.NaN,
      users: limits.users ?? Number.NaN,
    });
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          Object.entries(toFieldErrors(parsed.error)).map(([k, v]) => [`limits.${k}`, v]),
        ),
      );
      return;
    }
    setErrors({});
    saveLimits.mutate(parsed.data, {
      onSuccess: () => toast.success('Limits saved'),
      onError: (e) => {
        setErrors(serverFieldErrors(e));
        toast.error(adminErrorText(e));
      },
    });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-2">
          <CardTitle className="mr-auto text-base">Features</CardTitle>
          {FEATURE_PRESETS.map((p) => (
            <Button
              key={p.label}
              variant="outline"
              size="sm"
              onClick={() => setFeatures([...p.features])}
            >
              {p.label}
            </Button>
          ))}
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {ADMIN_FEATURE_CODES.map((f) => (
              <label
                key={f}
                className="flex items-center gap-3 rounded-md border bg-card px-3 py-2 text-sm"
              >
                <Checkbox
                  checked={features.includes(f)}
                  onCheckedChange={(on) =>
                    setFeatures(
                      on
                        ? ADMIN_FEATURE_CODES.filter((x) => x === f || features.includes(x))
                        : features.filter((x) => x !== f),
                    )
                  }
                />
                <span className="flex-1">{FEATURE_LABELS[f]}</span>
                <code className="font-mono text-[10px] text-muted-foreground">{f}</code>
              </label>
            ))}
          </div>
          {other.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Also enabled, not changeable here: {other.join(', ')}.
            </p>
          )}
          {errors.features && (
            <p className="text-xs text-status-danger-fg" role="alert">
              {errors.features}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Turning a feature off hides its screens for this business at once. Its data is kept.
          </p>
          <div className="flex justify-end">
            <NeedsApi capability="adminTenantPlan">
              <Button
                disabled={!can || !featuresChanged}
                loading={saveFeatures.isPending}
                onClick={submitFeatures}
              >
                Save features
              </Button>
            </NeedsApi>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Limits</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-4 sm:grid-cols-3">
            {LIMIT_KEYS.map((k) => (
              <Field
                key={k}
                label={`Max ${k}`}
                hint={tenant.usage[k] !== undefined ? `${tenant.usage[k]} in use` : undefined}
                error={errors[`limits.${k}`]}
              >
                {(id) => (
                  <NumberInput
                    id={id}
                    value={limits[k]}
                    min={1}
                    max={1000}
                    onChange={(v) => setLimits({ ...limits, [k]: v })}
                  />
                )}
              </Field>
            ))}
          </div>
          <div className="flex justify-end">
            <NeedsApi capability="adminTenantPlan">
              <Button
                disabled={!can || !limitsChanged}
                loading={saveLimits.isPending}
                onClick={submitLimits}
              >
                Save limits
              </Button>
            </NeedsApi>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
