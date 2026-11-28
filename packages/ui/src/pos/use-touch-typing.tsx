import * as React from 'react';
import { createPortal } from 'react-dom';
import { TouchKeyboard, type TouchKeyboardLayout, type TouchKeyboardProps } from './touch-keyboard';

export interface TouchTypingOptions {
  /** Show the on-screen keyboard at all (the app decides: touch till, setting, screen width). */
  enabled: boolean;
  value: string;
  onChange: (value: string) => void;
  layout?: TouchKeyboardLayout;
  maxLength?: number;
  /** First letter of each word a capital (names, labels). */
  capitalize?: boolean;
  /**
   * Fixed to the bottom of the screen (full pages: login, search bars) instead of right under
   * the field (inside popups, where nothing should be covered).
   */
  docked?: boolean;
  /** Done: e.g. send the form. Default: just close the keyboard. */
  onDone?: () => void;
  labels?: TouchKeyboardProps['labels'];
  ariaLabel?: string;
}

/**
 * Adds the on-screen keyboard to any text field (A-355, A-356): spread `fieldProps` on the
 * input (they keep the device's own keyboard down and track focus) and render `keyboard` where
 * it should appear. It shows while the field has the focus; key presses don't take it away.
 */
export function useTouchTyping({
  enabled,
  value,
  onChange,
  layout = 'letters',
  maxLength,
  capitalize = false,
  docked = false,
  onDone,
  labels,
  ariaLabel,
}: TouchTypingOptions) {
  const [focused, setFocused] = React.useState(false);
  const field = React.useRef<HTMLElement | null>(null);
  const put = (next: string) => onChange(maxLength ? next.slice(0, maxLength) : next);

  const fieldProps: {
    inputMode?: 'none';
    onFocus?: React.FocusEventHandler<HTMLElement>;
    onBlur?: React.FocusEventHandler<HTMLElement>;
  } = enabled
    ? {
        inputMode: 'none',
        onFocus: (e) => {
          field.current = e.currentTarget;
          setFocused(true);
        },
        onBlur: () => setFocused(false),
      }
    : {};

  const board =
    enabled && focused ? (
      <TouchKeyboard
        layout={layout}
        {...(labels ? { labels } : {})}
        {...(ariaLabel ? { ariaLabel } : {})}
        autoShift={capitalize && (!value || value.endsWith(' '))}
        onInput={(text) => put(value + text)}
        onBackspace={() => put(value.slice(0, -1))}
        onDone={() => {
          field.current?.blur();
          onDone?.();
        }}
        className={docked ? undefined : 'mt-2'}
      />
    ) : null;

  const keyboard =
    board && docked
      ? createPortal(
          <div
            data-slot="docked-touch-keyboard"
            className="fixed inset-x-0 bottom-0 z-overlay border-t bg-background p-2 shadow-lg"
          >
            <div className="mx-auto max-w-4xl">{board}</div>
          </div>,
          document.body,
        )
      : board;

  return { fieldProps, keyboard };
}
