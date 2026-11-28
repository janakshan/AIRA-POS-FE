import { ArrowBigUpIcon, CornerDownLeftIcon, DeleteIcon } from 'lucide-react';
import * as React from 'react';
import { cn } from '@rbp/utils';

/**
 * Which keys the touch keyboard shows. `letters`: names, labels, notes, search. `email` adds @ .
 * and .com. `password` keeps presses from lighting up, so nobody behind can read them.
 */
export type TouchKeyboardLayout = 'letters' | 'email' | 'password';

export interface TouchKeyboardProps {
  layout?: TouchKeyboardLayout;
  /** Typed characters (one key, or ".com"). */
  onInput: (text: string) => void;
  onBackspace: () => void;
  /** Done / Enter: confirm the field (e.g. send the form). */
  onDone?: () => void;
  /**
   * Capitalise the next letter once (start of a name, after a space). Shift still toggles case
   * by hand.
   */
  autoShift?: boolean;
  labels?: {
    space?: string;
    backspace?: string;
    done?: string;
    shift?: string;
    symbols?: string;
    letters?: string;
  };
  /** Accessible name of the key group, e.g. "Keyboard". */
  ariaLabel?: string;
  className?: string;
}

const LETTER_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const SYMBOL_ROWS = ['1234567890', '-/:;()&@"', ".,?!'#+_"];

/**
 * On-screen ABC keyboard for touch tills (A-355), for anywhere text is typed without a physical
 * keyboard. Keys are ≥48px tall. Presses never take the focus from the field, so the caret and
 * the field the keyboard types into stay put. The `123` key switches to digits and symbols.
 */
export function TouchKeyboard({
  layout = 'letters',
  onInput,
  onBackspace,
  onDone,
  autoShift = false,
  labels = {},
  ariaLabel = 'Keyboard',
  className,
}: TouchKeyboardProps) {
  const [shift, setShift] = React.useState(false);
  const [symbols, setSymbols] = React.useState(false);
  const upper = shift !== autoShift;
  const secure = layout === 'password';

  // A key press must not move focus off the field it types into.
  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault();
  const key = cn(
    'flex h-12 min-w-0 flex-1 items-center justify-center rounded-lg border bg-card text-xl font-semibold shadow-xs focus-ring select-none',
    // A password's keys don't light up as they're pressed (shoulder surfing).
    !secure && 'active:bg-primary active:text-primary-foreground',
  );
  const type = (ch: string) => {
    onInput(upper && !symbols ? ch.toUpperCase() : ch);
    if (shift) setShift(false);
  };
  const rows = symbols ? SYMBOL_ROWS : LETTER_ROWS;

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-slot="touch-keyboard"
      className={cn('flex flex-col gap-1.5 rounded-xl bg-muted/60 p-2', className)}
    >
      {rows.map((row, i) => (
        <div key={row} className={cn('flex gap-1.5', i === 1 && !symbols && 'px-[5%]')}>
          {i === 2 && !symbols && (
            <button
              type="button"
              aria-label={labels.shift ?? 'Shift'}
              aria-pressed={upper}
              className={cn(key, 'flex-[1.5]', upper && 'bg-primary text-primary-foreground')}
              onPointerDown={keep}
              onMouseDown={keep}
              onClick={() => setShift((s) => !s)}
            >
              <ArrowBigUpIcon aria-hidden className="size-6" />
            </button>
          )}
          {[...row].map((ch) => (
            <button
              key={ch}
              type="button"
              className={key}
              onPointerDown={keep}
              onMouseDown={keep}
              onClick={() => type(ch)}
            >
              {upper && !symbols ? ch.toUpperCase() : ch}
            </button>
          ))}
          {i === 2 && (
            <button
              type="button"
              aria-label={labels.backspace ?? 'Backspace'}
              className={cn(key, 'flex-[1.5]')}
              onPointerDown={keep}
              onMouseDown={keep}
              onClick={onBackspace}
            >
              <DeleteIcon aria-hidden className="size-6" />
            </button>
          )}
        </div>
      ))}
      <div className="flex gap-1.5">
        <button
          type="button"
          className={cn(key, 'flex-[1.5] text-base')}
          onPointerDown={keep}
          onMouseDown={keep}
          onClick={() => setSymbols((s) => !s)}
        >
          {symbols ? (labels.letters ?? 'ABC') : (labels.symbols ?? '123')}
        </button>
        {layout === 'email' && (
          <button
            type="button"
            className={key}
            onPointerDown={keep}
            onMouseDown={keep}
            onClick={() => onInput('@')}
          >
            @
          </button>
        )}
        <button
          type="button"
          className={cn(key, 'flex-[5] text-base')}
          onPointerDown={keep}
          onMouseDown={keep}
          onClick={() => onInput(' ')}
        >
          {labels.space ?? 'space'}
        </button>
        {layout === 'email' && (
          <>
            <button
              type="button"
              className={key}
              onPointerDown={keep}
              onMouseDown={keep}
              onClick={() => onInput('.')}
            >
              .
            </button>
            <button
              type="button"
              className={cn(key, 'flex-[1.5] text-base')}
              onPointerDown={keep}
              onMouseDown={keep}
              onClick={() => onInput('.com')}
            >
              .com
            </button>
          </>
        )}
        {onDone && (
          <button
            type="button"
            className={cn(key, 'flex-[2] bg-primary text-base text-primary-foreground')}
            onPointerDown={keep}
            onMouseDown={keep}
            onClick={onDone}
          >
            <CornerDownLeftIcon aria-hidden className="size-5" />
            <span className="ml-1.5">{labels.done ?? 'Done'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
