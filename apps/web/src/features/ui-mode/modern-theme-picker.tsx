import type { ModernTheme } from '@rbp/types';
import { MODERN_THEMES } from '@rbp/types';
import { RadioCard, RadioGroup } from '@rbp/ui';
import { useTranslation } from 'react-i18next';

/** `custom` = the shop's own brand colour (primaryColor) on the default theme. */
export type ModernThemeChoice = ModernTheme | 'custom';

/**
 * Fixed preview colours (not live tokens), so each card shows its own theme whatever the shop
 * uses now. Keep in step with the [data-accent] blocks in packages/ui/src/styles/tokens.css.
 */
const PREVIEW: Record<ModernTheme, { sidebar: string; accent: string; primary: string }> = {
  blue: {
    sidebar: 'oklch(0.21 0.03 262)',
    accent: 'oklch(0.94 0.02 262)',
    primary: 'oklch(0.52 0.19 262)',
  },
  green: {
    sidebar: 'oklch(0.21 0.03 155)',
    accent: 'oklch(0.94 0.0233 155)',
    primary: 'oklch(0.5 0.14 155)',
  },
  teal: {
    sidebar: 'oklch(0.21 0.03 195)',
    accent: 'oklch(0.94 0.0167 195)',
    primary: 'oklch(0.5 0.1 195)',
  },
  purple: {
    sidebar: 'oklch(0.21 0.04 300)',
    accent: 'oklch(0.94 0.03 300)',
    primary: 'oklch(0.5 0.2 300)',
  },
  orange: {
    sidebar: 'oklch(0.21 0.03 45)',
    accent: 'oklch(0.94 0.0283 45)',
    primary: 'oklch(0.53 0.17 45)',
  },
  slate: {
    sidebar: 'oklch(0.21 0.01 260)',
    accent: 'oklch(0.94 0.005 260)',
    primary: 'oklch(0.42 0.03 260)',
  },
};

/** Miniature Modern screen in one theme: side menu, a highlighted row and the main button. */
function Thumbnail({ choice, customColor }: { choice: ModernThemeChoice; customColor: string }) {
  const c =
    choice === 'custom'
      ? { ...PREVIEW.blue, accent: '#ffffff', primary: customColor }
      : PREVIEW[choice];
  return (
    <span aria-hidden className="flex h-16 overflow-hidden rounded-md border bg-white">
      <span className="flex w-4 flex-col gap-0.5 p-0.5" style={{ backgroundColor: c.sidebar }}>
        <span className="h-1 rounded-sm bg-white/30" />
        <span className="h-1 rounded-sm bg-white/60" />
        <span className="h-1 rounded-sm bg-white/30" />
      </span>
      <span className="flex flex-1 flex-col gap-0.5 p-1">
        <span className="h-2 rounded-sm" style={{ backgroundColor: c.accent }} />
        <span className="grid flex-1 grid-cols-3 gap-0.5">
          {Array.from({ length: 3 }, (_, i) => (
            <span key={i} className="rounded-sm border border-neutral-200 bg-white" />
          ))}
        </span>
      </span>
      <span className="flex w-6 flex-col border-l border-neutral-200 bg-white p-0.5">
        <span className="mt-auto h-2.5 rounded-sm" style={{ backgroundColor: c.primary }} />
      </span>
    </span>
  );
}

export interface ModernThemePickerProps {
  value: ModernThemeChoice;
  onChange: (value: ModernThemeChoice) => void;
  /** Shown on the Custom card's preview. */
  customColor: string;
  label: string;
  disabled?: boolean;
}

/** Modern colour themes on SET-001; one choice for the whole business. */
export function ModernThemePicker({
  value,
  onChange,
  customColor,
  label,
  disabled,
}: ModernThemePickerProps) {
  const { t } = useTranslation();
  const options: ModernThemeChoice[] = [...MODERN_THEMES, 'custom'];
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(v) => onChange(v as ModernThemeChoice)}
      disabled={disabled}
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
    >
      {options.map((option) => (
        <RadioCard
          key={option}
          value={option}
          className="flex-col items-stretch [&>svg]:hidden"
          title={
            <>
              <Thumbnail choice={option} customColor={customColor} />
              <span className="mt-2 block text-sm font-semibold">{t(`modernTheme.${option}`)}</span>
            </>
          }
        />
      ))}
    </RadioGroup>
  );
}
