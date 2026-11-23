import { queryKeys } from '@rbp/api-client';
import type {
  EmployeeVerificationRequest,
  LoginRequest,
  MePreferencesRequest,
  MeResponse,
} from '@rbp/types';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { api } from '@/lib/api';
import { env } from '@/lib/env';
import { useOnlyConnected } from '@/lib/integration';
import { ALL_NAV_ITEMS, isPendingScreen } from '@/navigation/nav-config';
import { useUiModeOverride } from '@/features/ui-mode/ui-mode-store';
import { useSessionStore } from '@/stores/session-store';

/** What the modules the server lacks need, so they open on demo data. */
const PENDING = ALL_NAV_ITEMS.filter(isPendingScreen);
const PENDING_PERMISSIONS = [
  ...new Set(PENDING.flatMap((i) => (i.permission ? [i.permission] : []))),
];
const PENDING_FEATURES = [...new Set(PENDING.flatMap((i) => (i.feature ? [i.feature] : [])))];

/**
 * Demo view (real API, unconnected modules shown): admins also get the permissions and features
 * of the modules the server lacks, in this app only, so those screens work on demo data.
 */
function withDemoAccess(me: MeResponse): MeResponse {
  if (!me.permissions.includes('settings.manage')) return me;
  return {
    ...me,
    permissions: [...new Set([...me.permissions, ...PENDING_PERMISSIONS])],
    features: [...new Set([...me.features, ...PENDING_FEATURES])],
  };
}

export function useMe() {
  const token = useSessionStore((s) => s.accessToken);
  const locationId = useSessionStore((s) => s.locationId);
  const onlyConnected = useOnlyConnected();
  const demoAccess = env.demoData && !onlyConnected;
  const select = useCallback(
    (me: MeResponse) => (demoAccess ? withDemoAccess(me) : me),
    [demoAccess],
  );
  return useQuery({
    queryKey: queryKeys.me(token, locationId),
    queryFn: ({ signal }) => api.identity.me(signal),
    select,
    enabled: !!token,
    staleTime: 5 * 60_000,
    // Keep the shell on screen while switching location — but not after sign-out, or the stale
    // /me keeps scoped queries (e.g. the root reason prompt) "ready" and firing without a token.
    placeholderData: token ? keepPreviousData : undefined,
  });
}

export function useLogin() {
  const signIn = useSessionStore((s) => s.signIn);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => api.auth.login(body),
    onSuccess: ({ accessToken }) => {
      queryClient.clear();
      signIn(accessToken);
    },
  });
}

export function useLogout() {
  const signOut = useSessionStore((s) => s.signOut);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.auth.logout().catch(() => undefined),
    onSettled: () => {
      useUiModeOverride.getState().setOverride(null);
      signOut();
      queryClient.clear();
    },
  });
}

/** Switch operating location; all location-scoped queries re-key automatically. */
export function useSwitchLocation() {
  const setLocation = useSessionStore((s) => s.setLocation);
  const setDevice = useSessionStore((s) => s.setDevice);
  return (locationId: string) => {
    setDevice(null);
    setLocation(locationId);
  };
}

export function useVerifyEmployee() {
  return useMutation({
    mutationFn: (body: EmployeeVerificationRequest) => api.identity.verifyEmployee(body),
  });
}

/** The signed-in login's own preferences (screen style); /me is refreshed with the result. */
export function useSaveMyPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: MePreferencesRequest) => api.identity.savePreferences(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });
}
