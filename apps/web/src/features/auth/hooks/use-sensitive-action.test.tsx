import type { SensitiveActionCode, SensitiveActionContext } from '@rbp/types';
import { render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { api } from '@/lib/api';
import { useSessionStore } from '@/stores/session-store';
import { useMe } from '../api/queries';
import { usePinPromptStore } from '../store/pin-prompt-store';
import { useSensitiveAction } from './use-sensitive-action';

type Confirm = ReturnType<typeof useSensitiveAction>;
let confirm: Confirm | null = null;
function Harness({ onReady }: { onReady: (c: Confirm) => void }) {
  const c = useSensitiveAction();
  const me = useMe();
  // Braces: an arrow that returned `c` would hand React the confirm function as the effect's
  // cleanup, and React would call it with no options on unmount.
  useEffect(() => {
    onReady(c);
  }, [c, onReady]);
  return me.data ? <p>ready</p> : null;
}

async function signedInAs(email: string) {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  queryClient.clear();
  render(
    <AppProviders>
      <Harness
        onReady={(c) => {
          confirm = c;
        }}
      />
    </AppProviders>,
  );
  await screen.findByText('ready');
}

afterEach(() => {
  usePinPromptStore.getState().close();
  confirm = null;
});

// The server takes the approver's PIN for void and return since pos_backend 66244c3
// (FRONTEND_TICKET_VOID_RETURN_MANAGER_PIN): a cashier is asked for a manager's PIN, as for any
// other sensitive action, instead of being told a manager must sign in.
describe('void / return by a cashier with the manager PIN', () => {
  it.each(['pos.invoice.void', 'pos.return'] as const)(
    'asks a cashier for the PIN for %s',
    async (action: SensitiveActionCode) => {
      await signedInAs('cashier@pilot.demo');
      let result: SensitiveActionContext | null | undefined;
      void confirm!(action, { reasonTitle: 'Why?' }).then((r) => (result = r));
      await waitFor(() => expect(usePinPromptStore.getState().prompt?.action).toBe(action));
      // Waiting for the PIN, not refused up front.
      expect(result).toBeUndefined();
    },
  );
});
