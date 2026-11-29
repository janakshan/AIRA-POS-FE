import { screen, waitFor, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { expect } from 'vitest';

/**
 * A-366: the one-screen approval (remove / reduce a saved item, cancel a saved order). Picks
 * what happens to the food (when asked), the reason (the first one unless named), then types
 * the PIN, whose last digit finishes it.
 */
export async function approveOnOneScreen(
  user: ReturnType<typeof userEvent.setup>,
  title: RegExp | string,
  { food, reason, pin = '2222' }: { food?: RegExp; reason?: string | RegExp; pin?: string } = {},
) {
  const dialog = await screen.findByRole('dialog', { name: title });
  // What it said, kept for checks after it has closed.
  const text = dialog.textContent ?? '';
  if (food) await user.click(within(dialog).getByRole('radio', { name: food }));
  const why = within(within(dialog).getByRole('radiogroup', { name: 'Why?' }));
  await user.click(
    reason ? why.getByRole('radio', { name: reason }) : why.getAllByRole('radio')[0]!,
  );
  for (const d of pin) await user.click(within(dialog).getByRole('button', { name: d }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: title })).not.toBeInTheDocument(),
  );
  return text;
}
