import type { UiMode } from '@rbp/types';
import { RadioCard, RadioGroup } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { useTranslation } from 'react-i18next';

/** `inherit` = follow the next level up (till → shop, staff → till). */
export type UiModeChoice = UiMode | 'inherit';

/** Miniature of each screen style so admins pick by sight, not by name. */
function Thumbnail({ mode }: { mode: UiModeChoice }) {
  if (mode === 'inherit') {
    return (
      <span className="flex h-20 items-center justify-center rounded-md border border-dashed text-2xl text-muted-foreground">
        ↑
      </span>
    );
  }
  if (mode === 'classic') {
    return (
      <span aria-hidden className="flex h-20 flex-col overflow-hidden rounded-md border bg-white">
        <span className="h-3 bg-black" />
        <span className="flex flex-1 gap-0.5 p-0.5">
          <span className="w-3 bg-black" />
          <span className="grid flex-1 grid-cols-3 gap-0.5">
            {['#e11d48', '#f97316', '#2563eb', '#16a34a', '#eab308', '#111827'].map((c) => (
              <span key={c} style={{ backgroundColor: c }} />
            ))}
          </span>
          <span className="grid w-6 grid-cols-3 gap-px bg-white">
            {Array.from({ length: 9 }, (_, i) => (
              <span key={i} className="bg-lime-200" />
            ))}
          </span>
          <span className="flex w-4 flex-col gap-0.5 bg-neutral-300 p-px">
            <span className="h-2 bg-[coral]" />
            <span className="h-2 bg-[aquamarine]" />
            <span className="h-2 bg-purple-600" />
            <span className="mt-auto h-3 bg-blue-600" />
          </span>
        </span>
      </span>
    );
  }
  return (
    <span aria-hidden className="flex h-20 overflow-hidden rounded-md border bg-muted/40">
      <span className="w-3 bg-sidebar" />
      <span className="flex flex-1 flex-col gap-0.5 p-1">
        <span className="h-2 rounded-sm bg-card" />
        <span className="grid flex-1 grid-cols-3 gap-0.5">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className="rounded-sm border bg-card" />
          ))}
        </span>
      </span>
      <span className="flex w-7 flex-col gap-0.5 border-l bg-card p-1">
        <span className="h-1.5 rounded-sm bg-muted" />
        <span className="h-1.5 rounded-sm bg-muted" />
        <span className="mt-auto h-2.5 rounded-sm bg-primary" />
      </span>
    </span>
  );
}

export interface UiModePickerProps {
  value: UiModeChoice;
  onChange: (value: UiModeChoice) => void;
  /** Offer "follow …" (tills and staff), labelled with what it currently resolves to. */
  inheritLabel?: string;
  label: string;
  disabled?: boolean;
}

/** Classic / Modern chooser used on SET-001 (shop), SET-005 (till) and the user menu (staff). */
export function UiModePicker({
  value,
  onChange,
  inheritLabel,
  label,
  disabled,
}: UiModePickerProps) {
  const { t } = useTranslation();
  const options: UiModeChoice[] = inheritLabel
    ? ['inherit', 'modern', 'classic']
    : ['modern', 'classic'];
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(v) => onChange(v as UiModeChoice)}
      disabled={disabled}
      className={cn('grid gap-3', inheritLabel ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}
    >
      {options.map((option) => (
        <RadioCard
          key={option}
          value={option}
          className="flex-col items-stretch [&>svg]:hidden"
          title={
            <>
              <Thumbnail mode={option} />
              <span className="mt-2 block text-sm font-semibold">
                {option === 'inherit' ? inheritLabel : t(`uiMode.${option}`)}
              </span>
            </>
          }
          {...(option !== 'inherit' ? { description: t(`uiMode.${option}Hint`) } : {})}
        />
      ))}
    </RadioGroup>
  );
}
