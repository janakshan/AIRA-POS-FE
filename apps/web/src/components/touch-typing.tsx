import { Input, Textarea, type TouchTypingOptions } from '@rbp/ui';
import type { ComponentProps, Ref } from 'react';
import { useAppTouchTyping } from '@/lib/touch-typing';

type TouchFieldOptions = Pick<TouchTypingOptions, 'layout' | 'capitalize' | 'docked' | 'onDone'>;

/**
 * A text input that brings up the on-screen keyboard on touch tills. Takes `value` and
 * `onValueChange` (a react-hook-form field: `value={field.value} onValueChange={field.onChange}`).
 */
export function TouchInput({
  value,
  onValueChange,
  layout,
  capitalize,
  docked,
  onDone,
  onFocus,
  onBlur,
  ref,
  ...props
}: Omit<ComponentProps<typeof Input>, 'value' | 'onChange'> &
  TouchFieldOptions & {
    value: string;
    onValueChange: (value: string) => void;
    ref?: Ref<HTMLInputElement>;
  }) {
  const touch = useAppTouchTyping({
    value,
    onChange: onValueChange,
    ...(layout ? { layout } : {}),
    ...(capitalize ? { capitalize } : {}),
    ...(docked ? { docked } : {}),
    ...(onDone ? { onDone } : {}),
    ...(props.maxLength ? { maxLength: props.maxLength } : {}),
  });
  return (
    <>
      <Input
        ref={ref}
        {...props}
        value={value}
        {...(touch.fieldProps.inputMode ? { inputMode: touch.fieldProps.inputMode } : {})}
        onFocus={(e) => {
          touch.fieldProps.onFocus?.(e);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          touch.fieldProps.onBlur?.(e);
          onBlur?.(e);
        }}
        onChange={(e) => onValueChange(e.target.value)}
      />
      {touch.keyboard}
    </>
  );
}

/** A textarea that brings up the on-screen keyboard on touch tills (see TouchInput). */
export function TouchTextarea({
  value,
  onValueChange,
  layout,
  capitalize,
  docked,
  onDone,
  onFocus,
  onBlur,
  ref,
  ...props
}: Omit<ComponentProps<typeof Textarea>, 'value' | 'onChange'> &
  TouchFieldOptions & {
    value: string;
    onValueChange: (value: string) => void;
    ref?: Ref<HTMLTextAreaElement>;
  }) {
  const touch = useAppTouchTyping({
    value,
    onChange: onValueChange,
    ...(layout ? { layout } : {}),
    ...(capitalize ? { capitalize } : {}),
    ...(docked ? { docked } : {}),
    ...(onDone ? { onDone } : {}),
    ...(props.maxLength ? { maxLength: props.maxLength } : {}),
  });
  return (
    <>
      <Textarea
        ref={ref}
        {...props}
        value={value}
        {...(touch.fieldProps.inputMode ? { inputMode: touch.fieldProps.inputMode } : {})}
        onFocus={(e) => {
          touch.fieldProps.onFocus?.(e);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          touch.fieldProps.onBlur?.(e);
          onBlur?.(e);
        }}
        onChange={(e) => onValueChange(e.target.value)}
      />
      {touch.keyboard}
    </>
  );
}
