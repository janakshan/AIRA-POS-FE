import { queryKeys } from '@rbp/api-client';
import { useQuery } from '@tanstack/react-query';
import { TEST_LOGINS } from '@/features/auth/test-logins';
import { env } from '@/lib/env';
import { devApi } from './dev-api';

/**
 * Demo logins for the login page. Mock mode asks MSW; real mode never calls the API for them and
 * only shows the fixed test-server list when VITE_SHOW_TEST_LOGINS=true.
 */
export function useDemoAccounts() {
  return useQuery({
    queryKey: queryKeys.dev.demoAccounts(),
    queryFn: env.isMock ? devApi.demoAccounts : async () => TEST_LOGINS,
    enabled: env.isMock || env.showTestLogins,
    staleTime: Infinity,
  });
}

export function useDevTenants(enabled: boolean) {
  return useQuery({ queryKey: queryKeys.dev.tenants(), queryFn: devApi.tenants, enabled });
}

export function useDevMembers(tenantId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.dev.members(tenantId),
    queryFn: () => devApi.members(tenantId ?? ''),
    enabled: enabled && !!tenantId,
  });
}

export function useDevDevices(tenantId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.dev.devices(tenantId),
    queryFn: () => devApi.devices(tenantId ?? ''),
    enabled: enabled && !!tenantId,
  });
}
