import type { ColourPalette } from '@rbp/types';
import { COLOUR_PALETTES } from '@rbp/types';
import { RadioCard, RadioGroup } from '@rbp/ui';
import { useTranslation } from 'react-i18next';

/**
 * Fixed preview colours (not theme tokens): each card must show its palette whatever the shop
 * currently uses.
 */
const PREVIEW: Record<
  ColourPalette,
  { header: string; tiles: string[]; key: string; column: string; actions: string[] }
> = {
  original: {
    header: '#000000',
    tiles: ['#e11d48', '#f97316', '#2563eb', '#16a34a', '#eab308', '#111827'],
    key: '#d9f99d',
    column: '#d4d4d4',
    actions: ['coral', 'aquamarine', '#9333ea'],
  },
  semantic: {
    header: '#1e2a5a',
    tiles: ['#ffffff', '#ffffff', '#2f54d4', '#ffffff', '#ffffff', '#ffffff'],
    key: '#eef0f3',
    column: '#eef0f3',
    actions: ['#2f54d4', '#ffffff', '#ffffff'],
  },
};

/** Miniature of a screen in each palette so the owner picks by sight, not by name. */
function Thumbnail({ palette }: { palette: ColourPalette }) {
  const c = PREVIEW[palette];
  return (
    <span aria-hidden className="flex h-20 flex-col overflow-hidden rounded-md border bg-white">
      <span className="h-3" style={{ backgroundColor: c.header }} />
      <span className="flex flex-1 gap-0.5 p-0.5">
        <span className="w-3" style={{ backgroundColor: c.header }} />
        <span className="grid flex-1 grid-cols-3 gap-0.5">
          {c.tiles.map((bg, i) => (
            <span key={i} className="border border-black/10" style={{ backgroundColor: bg }} />
          ))}
        </span>
        <span className="grid w-6 grid-cols-3 gap-px bg-white">
          {Array.from({ length: 9 }, (_, i) => (
            <span key={i} style={{ backgroundColor: c.key }} />
          ))}
        </span>
        <span className="flex w-4 flex-col gap-0.5 p-px" style={{ backgroundColor: c.column }}>
          {c.actions.map((bg, i) => (
            <span key={i} className="h-2 border border-black/10" style={{ backgroundColor: bg }} />
          ))}
          {/* CASH: green in both palettes. */}
          <span className="mt-auto h-3 bg-[#16a34a]" />
        </span>
      </span>
    </span>
  );
}

export interface PalettePickerProps {
  value: ColourPalette;
  onChange: (value: ColourPalette) => void;
  label: string;
  disabled?: boolean;
}

/** Original / By meaning chooser on SET-001; one choice for the whole business. */
export function PalettePicker({ value, onChange, label, disabled }: PalettePickerProps) {
  const { t } = useTranslation();
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(v) => onChange(v as ColourPalette)}
      disabled={disabled}
      className="grid gap-3 sm:grid-cols-2"
    >
      {COLOUR_PALETTES.map((option) => (
        <RadioCard
          key={option}
          value={option}
          className="flex-col items-stretch [&>svg]:hidden"
          title={
            <>
              <Thumbnail palette={option} />
              <span className="mt-2 block text-sm font-semibold">{t(`palette.${option}`)}</span>
            </>
          }
          description={t(`palette.${option}Hint`)}
        />
      ))}
    </RadioGroup>
  );
}
