import { ClassicButton, type ClassicTone, ResponsiveDialog } from '@rbp/ui';
import { DeleteIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CalcKey, INITIAL_CALC, calcKeyFromKeyboard, pressCalcKey } from '../lib/calculator';

export interface CalculatorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface KeyDef {
  key: CalcKey;
  tone: ClassicTone;
  className?: string;
}

const KEYS: KeyDef[] = [
  { key: 'clear', tone: 'cancel' },
  { key: 'back', tone: 'backspace' },
  { key: '%', tone: 'plain' },
  { key: '÷', tone: 'plain' },
  ...(['7', '8', '9'] as const).map((key) => ({ key, tone: 'key' as const })),
  { key: '×', tone: 'plain' },
  ...(['4', '5', '6'] as const).map((key) => ({ key, tone: 'key' as const })),
  { key: '−', tone: 'plain' },
  ...(['1', '2', '3'] as const).map((key) => ({ key, tone: 'key' as const })),
  { key: '+', tone: 'plain' },
  { key: '0', tone: 'key', className: 'col-span-2' },
  { key: '.', tone: 'key' },
  { key: '=', tone: 'enter' },
];

/**
 * Classic Tools → Calculator (A-397): a stand-alone till calculator for change, splits and
 * quick sums. Nothing it does touches a sale. Works by touch or keyboard; Esc closes it.
 */
export function CalculatorDialog({ open, onOpenChange }: CalculatorDialogProps) {
  const { t } = useTranslation('pos');
  const [state, setState] = useState(INITIAL_CALC);

  // Fresh calculator each time it opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setState(INITIAL_CALC);
  }

  const press = (key: CalcKey) => setState((s) => pressCalcKey(s, key));

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = calcKeyFromKeyboard(e.key);
      if (!key) return;
      // Stops Enter from also clicking the focused button.
      e.preventDefault();
      setState((s) => pressCalcKey(s, key));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const label = (key: CalcKey): string => {
    switch (key) {
      case 'clear':
        return t('calculator.clear');
      case 'back':
        return t('calculator.backspace');
      case '+':
        return t('calculator.plus');
      case '−':
        return t('calculator.minus');
      case '×':
        return t('calculator.times');
      case '÷':
        return t('calculator.divide');
      case '%':
        return t('calculator.percent');
      case '.':
        return t('calculator.point');
      case '=':
        return t('calculator.equals');
      default:
        return key;
    }
  };

  const shown = state.error ? t('calculator.error') : (state.result ?? (state.entry || '0'));

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('calculator.title')}
      closeLabel={t('closeSale')}
      size="sm"
    >
      <div
        className="rounded-md border bg-muted px-4 py-3 text-right"
        data-testid="calculator-display"
      >
        <p className="min-h-5 truncate text-sm text-muted-foreground">{state.history ?? ''}</p>
        <output
          aria-live="polite"
          className={
            state.error
              ? 'block truncate text-2xl font-bold text-destructive'
              : 'block truncate font-mono text-4xl font-bold tabular-nums'
          }
        >
          {shown}
        </output>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2">
        {KEYS.map(({ key, tone, className }) => {
          const text = label(key);
          const symbol = key === 'clear' ? 'C' : key === '=' ? '=' : key;
          return (
            <ClassicButton
              key={key}
              tone={tone}
              aria-label={text}
              className={`h-16 text-2xl ${className ?? ''}`}
              onClick={() => press(key)}
            >
              {key === 'back' ? <DeleteIcon aria-hidden /> : symbol}
            </ClassicButton>
          );
        })}
      </div>
    </ResponsiveDialog>
  );
}
