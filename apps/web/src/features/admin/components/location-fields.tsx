import type { LocationType } from '@rbp/types';
import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '@rbp/ui';
import { PercentInput } from '@/features/settings/components/percent-input';
import { LOCATION_TYPES, type TenantDraft } from '../lib/draft';
import { Field } from './field';

export type LocationDraft = TenantDraft['location'];

const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

/** First location in ADM-002 and "Add location" in ADM-004. */
export function LocationFields({
  value: l,
  set,
  errors,
  prefix = 'location.',
}: {
  value: LocationDraft;
  set: (patch: Partial<LocationDraft>) => void;
  errors: Record<string, string>;
  /** Error key prefix: `location.` inside the create wizard, none for the add-location form. */
  prefix?: string;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label="Location code"
        hint="Capital letters, digits and _"
        error={errors[`${prefix}code`]}
      >
        {(id) => (
          <Input
            id={id}
            value={l.code}
            className="uppercase"
            onChange={(e) => set({ code: e.target.value.toUpperCase() })}
          />
        )}
      </Field>
      <Field label="Type" error={errors[`${prefix}type`]}>
        {(id) => (
          <Select value={l.type} onValueChange={(v) => set({ type: v as LocationType })}>
            <SelectTrigger id={id} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOCATION_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {title(t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </Field>
      <Field label="Location name" error={errors[`${prefix}name`]} wide>
        {(id) => (
          <Input
            id={id}
            value={l.name}
            placeholder="Main Restaurant"
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
      </Field>
      <Field
        label="Address"
        hint="One receipt line per line"
        error={errors[`${prefix}address`]}
        wide
      >
        {(id) => (
          <Textarea
            id={id}
            rows={2}
            value={l.address}
            maxLength={160}
            onChange={(e) => set({ address: e.target.value })}
          />
        )}
      </Field>
      <Field label="Service charge" error={errors[`${prefix}serviceChargeBps`]}>
        {(id) => (
          <PercentInput
            id={id}
            value={l.serviceChargeBps}
            onChange={(v) => set({ serviceChargeBps: v })}
          />
        )}
      </Field>
      <Field label="Tax rate" error={errors[`${prefix}taxRateBps`]}>
        {(id) => (
          <PercentInput id={id} value={l.taxRateBps} onChange={(v) => set({ taxRateBps: v })} />
        )}
      </Field>
      <Field label="Tax label" error={errors[`${prefix}taxLabel`]}>
        {(id) => (
          <Input
            id={id}
            value={l.taxLabel}
            maxLength={12}
            onChange={(e) => set({ taxLabel: e.target.value })}
          />
        )}
      </Field>
      <Field label="Receipt footer" error={errors[`${prefix}receiptFooter`]}>
        {(id) => (
          <Input
            id={id}
            value={l.receiptFooter}
            maxLength={120}
            onChange={(e) => set({ receiptFooter: e.target.value })}
          />
        )}
      </Field>
    </div>
  );
}
