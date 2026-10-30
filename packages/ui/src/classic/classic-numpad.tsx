import { DeleteIcon } from 'lucide-react';
import * as React from 'react';
import { cn } from '@rbp/utils';
import { applyKey } from '../pos/numeric-keypad';
import type { KeypadKey } from '../pos/key-grid';
import { ClassicButton } from './classic-button';

export interface ClassicNumpadProps {
  value: string;
  onChange: (value: string) => void;
  /** The tall yellow Enter key. */
  onEnter?: () => void;
  mode?: 'integer' | 'decimal';
  maxLength?: number;
  enterLabel: string;
  backspaceLabel: string;
  disabled?: boolean;
  /** Take digits, Backspace and Enter from a physical keyboard while mounted. */
  captureKeyboard?: boolean;
  className?: string;
}

const OPEN_LAYER = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/**
 * The old Venmean keypad: 7-8-9 / 4-5-6 / 1-2-3 / wide 0 and ".", Back Space top right and a
 * tall yellow Enter down the right side. Back Space clears one digit at a time, as before.
 */
export function ClassicNumpad({
  value,
  onChange,
  onEnter,
  mode = 'integer',
  maxLength = 9,
  enterLabel,
  backspaceLabel,
  disabled,
  captureKeyboard = true,
  className,
}: ClassicNumpadProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const press = React.useEffectEvent((key: KeypadKey) =>
    onChange(applyKey(value, key, { mode, maxLength })),
  );
  const enter = React.useEffectEvent(() => onEnter?.());

  React.useEffect(() => {
    if (!captureKeyboard || disabled) return;
    function handler(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable]')) return;
      // Only the keypad on the top-most layer takes keys (a PIN dialog may be open above).
      const layers = document.querySelectorAll<HTMLElement>(OPEN_LAYER);
      const top = layers[layers.length - 1];
      if (top ? !top.contains(ref.current) : false) return;
      if (/^\d$/.test(e.key)) press(e.key as KeypadKey);
      else if (e.key === '.' && mode === 'decimal') press('.');
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Enter' && onEnter) enter();
      else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [captureKeyboard, disabled, mode, onEnter]);

  const key = (k: KeypadKey, extra?: string) => (
    <ClassicButton
      key={k}
      tone="key"
      disabled={disabled}
      className={cn('text-2xl tabular', extra)}
      onClick={() => onChange(applyKey(value, k, { mode, maxLength }))}
    >
      {k}
    </ClassicButton>
  );

  return (
    <div
      ref={ref}
      className={cn('grid grid-cols-4 grid-rows-4 gap-1.5 [&>button]:min-h-0', className)}
    >
      {key('7')}
      {key('8')}
      {key('9')}
      <ClassicButton
        tone="backspace"
        disabled={disabled}
        aria-label={backspaceLabel}
        onClick={() => onChange(applyKey(value, 'back'))}
      >
        <DeleteIcon aria-hidden />
      </ClassicButton>
      {key('4')}
      {key('5')}
      {key('6')}
      <ClassicButton
        tone="enter"
        disabled={disabled || !onEnter}
        className="row-span-3 text-xl"
        onClick={onEnter}
      >
        {enterLabel}
      </ClassicButton>
      {key('1')}
      {key('2')}
      {key('3')}
      {key('0', mode === 'decimal' ? 'col-span-2' : 'col-span-3')}
      {mode === 'decimal' && key('.')}
    </div>
  );
}
