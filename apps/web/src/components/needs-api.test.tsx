import { TooltipProvider } from '@rbp/ui';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@/stores/ui-store';

const load = async (isMock: boolean) => {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: { apiMode: isMock ? 'mock' : 'real', isMock, release: isMock ? null : 1 },
  }));
  return import('./needs-api');
};

afterEach(() => {
  vi.doUnmock('@/lib/env');
  useUiStore.setState({ onlyConnected: false });
});

describe('NeedsApi', () => {
  it('disables the action and marks it when the backend lacks it', async () => {
    const { NeedsApi } = await load(false);
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <NeedsApi capability="roleDelete">
          <button type="button" onClick={onClick}>
            Delete role
          </button>
        </NeedsApi>
      </TooltipProvider>,
    );
    const button = screen.getByRole('button', { name: 'Delete role' });
    expect(button).toBeDisabled();
    expect(screen.getByText('Needs API')).toBeInTheDocument();
    await userEvent.click(button).catch(() => {});
    expect(onClick).not.toHaveBeenCalled();
  });

  it('leaves the action untouched in mock mode', async () => {
    const { NeedsApi } = await load(true);
    render(
      <NeedsApi capability="roleDelete">
        <button type="button">Delete role</button>
      </NeedsApi>,
    );
    expect(screen.getByRole('button', { name: 'Delete role' })).toBeEnabled();
    expect(screen.queryByText('Needs API')).not.toBeInTheDocument();
  });

  it('leaves the action out when only connected modules are wanted', async () => {
    const { NeedsApi } = await load(false);
    const { useUiStore: store } = await import('@/stores/ui-store');
    store.setState({ onlyConnected: true });
    render(
      <NeedsApi capability="roleDelete">
        <button type="button">Delete role</button>
      </NeedsApi>,
    );
    expect(screen.queryByRole('button', { name: 'Delete role' })).not.toBeInTheDocument();
  });
});
