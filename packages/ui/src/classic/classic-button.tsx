import * as React from 'react';
import { cn } from '@rbp/utils';

/** Old Venmean action colours. Each tone keeps one meaning on every Classic screen. */
const TONES = {
  newSale: 'bg-classic-new-sale text-classic-new-sale-fg',
  refresh: 'bg-classic-refresh text-classic-refresh-fg',
  tools: 'bg-classic-tools text-classic-tools-fg',
  current: 'bg-classic-current text-classic-current-fg',
  table: 'bg-classic-table text-classic-table-fg',
  find: 'bg-classic-find text-classic-find-fg',
  customer: 'bg-classic-customer text-classic-customer-fg',
  cash: 'bg-classic-cash text-classic-cash-fg',
  cancel: 'bg-classic-cancel text-classic-cancel-fg',
  enter: 'bg-classic-enter text-classic-enter-fg',
  key: 'bg-classic-key text-classic-key-fg',
  backspace: 'bg-classic-backspace text-classic-backspace-fg',
  quickCash: 'bg-classic-quick-cash text-classic-quick-cash-fg',
  takeaway: 'bg-classic-takeaway text-classic-takeaway-fg',
  phone: 'bg-classic-phone text-classic-phone-fg',
  held: 'bg-classic-held text-classic-held-fg',
  parked: 'bg-classic-parked text-classic-parked-fg',
  staffMeal: 'bg-classic-staff-meal text-classic-staff-meal-fg',
  subcategory: 'bg-classic-subcategory text-classic-subcategory-fg',
  dark: 'bg-classic-rail text-classic-rail-foreground',
  plain: 'bg-card text-card-foreground border',
} as const;

export type ClassicTone = keyof typeof TONES;

export interface ClassicButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ClassicTone;
  /** Selected state (e.g. the open category): the old grey highlight. */
  selected?: boolean;
}

/**
 * Big, flat, bold Classic button. Press feedback is a quick darken (the original had none),
 * which is the "modern finish" on top of the old layout.
 */
export const ClassicButton = React.forwardRef<HTMLButtonElement, ClassicButtonProps>(
  function ClassicButton({ tone = 'plain', selected, className, type = 'button', ...props }, ref) {
    return (
      <button
        ref={ref}
        type={type}
        data-selected={selected || undefined}
        className={cn(
          'flex min-h-(--touch-pos) touch-manipulation items-center justify-center gap-2 rounded-md px-3 text-center text-lg leading-tight font-bold shadow-sm focus-ring transition-[filter,transform,background-color,color,box-shadow] duration-150 select-none',
          'active:scale-[0.98] active:brightness-90 [&_svg]:size-6 [&_svg]:shrink-0',
          // Unavailable reads as plainly grey in every tone, not a washed-out version of its colour.
          'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-muted disabled:text-muted-foreground/70 disabled:shadow-none',
          // aria-disabled: looks the same but still takes a tap, so it can say why (touch tills).
          'aria-disabled:cursor-not-allowed aria-disabled:border-transparent aria-disabled:bg-muted aria-disabled:text-muted-foreground/70 aria-disabled:shadow-none aria-disabled:active:scale-100 aria-disabled:active:brightness-100',
          TONES[tone],
          selected && 'bg-classic-selected text-foreground ring-2 ring-foreground/40',
          className,
        )}
        {...props}
      />
    );
  },
);
