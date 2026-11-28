import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@/stores/ui-store';
import { TouchInput } from './touch-typing';

/** A touch till at tablet width or wider. */
function touchScreen() {
  const real = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    ...real(query),
    matches: query.includes('coarse') || query.includes('min-width: 768px'),
  })) as typeof window.matchMedia;
  return () => {
    window.matchMedia = real;
  };
}

function Field(props: Partial<Parameters<typeof TouchInput>[0]>) {
  const [value, setValue] = useState('');
  return (
    <label>
      Name
      <TouchInput value={value} onValueChange={setValue} {...props} />
    </label>
  );
}

describe('TouchInput (A-356)', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = touchScreen();
    useUiStore.setState({ touchKeyboard: 'auto' });
  });
  afterEach(() => restore());

  it('opens the keyboard when tapped and types through its keys', async () => {
    const user = userEvent.setup();
    render(<Field capitalize />);
    const input = screen.getByLabelText('Name');
    expect(screen.queryByRole('group', { name: 'Keyboard' })).not.toBeInTheDocument();
    await user.click(input);
    // The till's own keyboard stays down while ours shows.
    expect(input).toHaveAttribute('inputmode', 'none');
    const keyboard = screen.getByRole('group', { name: 'Keyboard' });
    for (const ch of 'ab')
      await user.click(within(keyboard).getByRole('button', { name: new RegExp(`^${ch}$`, 'i') }));
    await user.click(within(keyboard).getByRole('button', { name: 'space' }));
    await user.click(within(keyboard).getByRole('button', { name: /^c$/i }));
    expect(input).toHaveValue('Ab C');
    // Done closes it.
    await user.click(within(keyboard).getByRole('button', { name: /Done/ }));
    expect(screen.queryByRole('group', { name: 'Keyboard' })).not.toBeInTheDocument();
  });

  it('password keys never light up, and Done runs onDone', async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    render(<Field layout="password" onDone={done} />);
    await user.click(screen.getByLabelText('Name'));
    const key = within(screen.getByRole('group', { name: 'Keyboard' })).getByRole('button', {
      name: /^q$/i,
    });
    expect(key.className).not.toMatch(/active:bg-primary/);
    await user.click(screen.getByRole('button', { name: /Done/ }));
    expect(done).toHaveBeenCalledOnce();
  });

  it('docks at the bottom of the screen on full pages', async () => {
    const user = userEvent.setup();
    render(<Field docked />);
    await user.click(screen.getByLabelText('Name'));
    expect(
      screen
        .getByRole('group', { name: 'Keyboard' })
        .closest('[data-slot="docked-touch-keyboard"]'),
    ).toBeInTheDocument();
  });

  it('stays away on a till set to Off, or when not a touch screen', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ touchKeyboard: 'off' });
    render(<Field />);
    await user.click(screen.getByLabelText('Name'));
    expect(screen.queryByRole('group', { name: 'Keyboard' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('inputmode', 'none');
  });
});
