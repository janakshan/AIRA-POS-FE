import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@/app/i18n';
import { onAppUpdated, useOfflineStore } from '@/features/offline/offline-store';
import { NewVersionBanner } from './new-version-banner';

vi.mock('@/lib/use-new-version', () => ({ useNewVersion: () => false }));

describe('app update on an offline till (FRONTEND_TICKET_OFFLINE_07, A-426)', () => {
  afterEach(() => {
    useOfflineStore.getState().setUpdateWaiting(false);
    useOfflineStore.getState().setEnabled(false);
  });

  it('never reloads by itself; Reload waits while items wait to upload', () => {
    useOfflineStore.getState().setEnabled(true);
    useOfflineStore.getState().setSync({ pending: 3 });
    onAppUpdated();
    expect(useOfflineStore.getState().updateWaiting).toBe(true);
    render(<NewVersionBanner />);
    expect(screen.getByText(/It loads once 3 items have uploaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeDisabled();
  });

  it('once everything has uploaded, Reload can be pressed', () => {
    useOfflineStore.getState().setEnabled(true);
    useOfflineStore.getState().setSync({ pending: 0 });
    onAppUpdated();
    render(<NewVersionBanner />);
    expect(screen.getByText('A new version is ready.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
  });
});
