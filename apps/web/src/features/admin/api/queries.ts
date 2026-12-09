import { detailFromRow } from '@rbp/api-client';
import { adminCan } from '@rbp/types';
import type {
  AdminBusinessPatch,
  AdminDevicePatch,
  AdminLocationPatch,
  AdminUserInput,
  AdminUserPatch,
  AdminUserSecret,
  AdminSupportSessionInput,
  AdminInvoiceStatus,
  AdminPaymentInput,
  AdminPlanInput,
  AdminSubscriptionInput,
  AnnouncementInput,
  AdminDeviceInput,
  AdminInviteInput,
  AdminPermission,
  PlatformAdmin,
  AdminLimits,
  AdminLocationInput,
  AdminTenantStatusChange,
  CreateTenantInput,
} from '@rbp/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supports } from '@/lib/integration';
import { useAdminKey } from '../lib/admin-key';
import { adminApi } from './admin-api';

export const adminKeys = {
  all: ['admin'] as const,
  tenants: ['admin', 'tenants'] as const,
  tenant: (id: string) => ['admin', 'tenant', id] as const,
  audit: (tenantId?: string, limit?: number) =>
    ['admin', 'audit', tenantId ?? null, limit ?? null] as const,
};

export function useAdminTenants() {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: adminKeys.tenants,
    queryFn: () => adminApi.listTenants(),
    enabled: !!key,
  });
}

/**
 * ADM-004. The real server has no GET /admin/tenants/:id yet: there the page shows what the list
 * row says (`partial`), and the sections that need the endpoint say so.
 */
export function useAdminTenant(id: string) {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: adminKeys.tenant(id),
    queryFn: async () => {
      if (supports('adminTenantDetail')) return adminApi.getTenant(id);
      const row = (await adminApi.listTenants()).find((t) => t.id === id);
      if (!row) throw new Error('Tenant not found');
      return detailFromRow(row);
    },
    enabled: !!key && !!id,
  });
}

export function useAdminAudit(params: { tenantId?: string; limit?: number } = {}) {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: adminKeys.audit(params.tenantId, params.limit),
    queryFn: () => adminApi.audit(params),
    enabled: !!key && supports('adminAudit'),
  });
}

export function useCreateTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, dryRun }: { input: CreateTenantInput; dryRun: boolean }) =>
      adminApi.createTenant(input, { dryRun }),
    onSuccess: (result) => {
      if (!result.dryRun) void qc.invalidateQueries({ queryKey: adminKeys.all });
    },
  });
}

/** Any change to a tenant: refresh the list, that tenant and the activity log. */
function useTenantMutation<V, R>(fn: (vars: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

export const useSetTenantStatus = (id: string) =>
  useTenantMutation((change: AdminTenantStatusChange) => adminApi.setStatus(id, change));

export const useSetTenantFeatures = (id: string) =>
  useTenantMutation((features: string[]) => adminApi.setFeatures(id, features));

export const useSetTenantLimits = (id: string) =>
  useTenantMutation((limits: AdminLimits) => adminApi.setLimits(id, limits));

export const useResetOwnerPassword = (id: string) =>
  useTenantMutation(() => adminApi.resetOwnerPassword(id));

export const useReissueDeviceCode = (id: string) =>
  useTenantMutation((deviceId: string) => adminApi.reissueDeviceCode(id, deviceId));

export const useAddTenantLocation = (id: string) =>
  useTenantMutation((location: AdminLocationInput) => adminApi.addLocation(id, location));

export const useAddTenantDevice = (id: string) =>
  useTenantMutation((device: AdminDeviceInput) => adminApi.addDevice(id, device));

// ── ADM-006 who is signed in, what they may do, admin accounts ───────────────

/** On the real server today only the shared key exists, and it can do everything. */
const KEY_ADMIN: PlatformAdmin = {
  id: 'key',
  name: 'Platform key',
  email: '',
  role: 'SUPER_ADMIN',
  status: 'ACTIVE',
};

export function useAdminMe() {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: ['admin', 'me', key],
    queryFn: () => (supports('adminAuth') ? adminApi.me() : Promise.resolve(KEY_ADMIN)),
    enabled: !!key,
    staleTime: Infinity,
  });
}

/** Whether the signed-in admin's role allows `permission` (false while loading). */
export function useAdminCan(permission: AdminPermission): boolean {
  const me = useAdminMe().data;
  return !!me && adminCan(me.role, permission);
}

export function usePlatformAdmins() {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: ['admin', 'admins'],
    queryFn: () => adminApi.admins(),
    enabled: !!key && supports('adminAuth'),
  });
}

function useAdminsMutation<V, R>(fn: (vars: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'admins'] }),
  });
}

export const useInviteAdmin = () =>
  useAdminsMutation((input: AdminInviteInput) => adminApi.inviteAdmin(input));
export const useUpdateAdmin = () =>
  useAdminsMutation(
    ({ id, patch }: { id: string; patch: Partial<Pick<PlatformAdmin, 'role' | 'status'>> }) =>
      adminApi.updateAdmin(id, patch),
  );
export const useResetAdminPassword = () =>
  useAdminsMutation((id: string) => adminApi.resetAdminPassword(id));

// ── ADM-004 remote control, ADM-007 announcements ────────────────────────────

export const useUpdateBusiness = (id: string) =>
  useTenantMutation((patch: AdminBusinessPatch) => adminApi.updateBusiness(id, patch));
export const useUpdateLocation = (id: string) =>
  useTenantMutation(({ locationId, patch }: { locationId: string; patch: AdminLocationPatch }) =>
    adminApi.updateLocation(id, locationId, patch),
  );
export const useAddUser = (id: string) =>
  useTenantMutation((input: AdminUserInput) => adminApi.addUser(id, input));
export const useUpdateUser = (id: string) =>
  useTenantMutation(({ userId, patch }: { userId: string; patch: AdminUserPatch }) =>
    adminApi.updateUser(id, userId, patch),
  );

/** One-click user actions (reset password / PIN, sign out, make owner). */
export const useUserAction = (id: string) =>
  useTenantMutation(
    ({
      userId,
      action,
    }: {
      userId: string;
      action: 'reset-password' | 'reset-pin' | 'sign-out' | 'make-owner';
    }): Promise<AdminUserSecret | null> => {
      switch (action) {
        case 'reset-password':
          return adminApi.resetUserPassword(id, userId);
        case 'reset-pin':
          return adminApi.resetUserPin(id, userId);
        case 'sign-out':
          return adminApi.signOutUser(id, userId).then(() => null);
        case 'make-owner':
          return adminApi.makeOwner(id, userId).then(() => null);
      }
    },
  );

export const useSignOutAll = (id: string) => useTenantMutation(() => adminApi.signOutAll(id));

export const useUpdateDevice = (id: string) =>
  useTenantMutation(({ deviceId, patch }: { deviceId: string; patch: AdminDevicePatch }) =>
    adminApi.updateDevice(id, deviceId, patch),
  );
export const useDeviceAction = (id: string) =>
  useTenantMutation(
    ({
      deviceId,
      action,
    }: {
      deviceId: string;
      action: 'unpair' | 'clear-pin-lock' | 'resnapshot';
    }) =>
      action === 'unpair'
        ? adminApi.unpairDevice(id, deviceId)
        : action === 'resnapshot'
          ? adminApi.resnapshotDevice(id, deviceId)
          : adminApi.clearPinLock(id, deviceId),
  );

export function useAnnouncements() {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: ['admin', 'announcements'],
    queryFn: () => adminApi.announcements(),
    enabled: !!key && supports('adminAnnouncements'),
  });
}
export const useSendAnnouncement = () =>
  useTenantMutation((input: AnnouncementInput) => adminApi.sendAnnouncement(input));
export const useWithdrawAnnouncement = () =>
  useTenantMutation((announcementId: string) => adminApi.withdrawAnnouncement(announcementId));

export function useTenantUsage(id: string) {
  const key = useAdminKey((s) => s.key);
  return useQuery({
    queryKey: ['admin', 'usage', id],
    queryFn: () => adminApi.usage(id, 30),
    enabled: !!key && !!id && supports('adminUsage'),
  });
}

export const useStartSupportSession = (id: string) =>
  useTenantMutation((input: AdminSupportSessionInput) => adminApi.supportSession(id, input));

// ── ADM-008/009 billing ───────────────────────────────────────────────────────

const billingOn = () => supports('adminBilling');

export function usePlans() {
  const key = useAdminKey((s) => s.key);
  const can = useAdminCan('billing.view');
  return useQuery({
    queryKey: ['admin', 'plans'],
    queryFn: () => adminApi.plans(),
    enabled: !!key && can && billingOn(),
  });
}

export function useBillingSummary() {
  const key = useAdminKey((s) => s.key);
  const can = useAdminCan('billing.view');
  return useQuery({
    queryKey: ['admin', 'billing', 'summary'],
    queryFn: () => adminApi.billingSummary(),
    enabled: !!key && can && billingOn(),
  });
}

export function useInvoices(params: { status?: AdminInvoiceStatus; tenantId?: string } = {}) {
  const key = useAdminKey((s) => s.key);
  const can = useAdminCan('billing.view');
  return useQuery({
    queryKey: ['admin', 'billing', 'invoices', params.status ?? null, params.tenantId ?? null],
    queryFn: () => adminApi.invoices(params),
    enabled: !!key && can && billingOn(),
  });
}

export function useSubscription(id: string) {
  const key = useAdminKey((s) => s.key);
  const can = useAdminCan('billing.view');
  return useQuery({
    queryKey: ['admin', 'billing', 'subscription', id],
    queryFn: () => adminApi.subscription(id),
    enabled: !!key && can && billingOn() && !!id,
  });
}

export const useSavePlan = () =>
  useTenantMutation(({ id, input }: { id?: string; input: AdminPlanInput }) =>
    id ? adminApi.updatePlan(id, input) : adminApi.createPlan(input),
  );
export const useSetSubscription = (id: string) =>
  useTenantMutation((input: AdminSubscriptionInput) => adminApi.setSubscription(id, input));
export const useIssueInvoice = (id: string) => useTenantMutation(() => adminApi.issueInvoice(id));
export const usePayInvoice = () =>
  useTenantMutation(({ invoiceId, input }: { invoiceId: string; input: AdminPaymentInput }) =>
    adminApi.payInvoice(invoiceId, input),
  );
export const useVoidInvoice = () =>
  useTenantMutation(({ invoiceId, reason }: { invoiceId: string; reason: string }) =>
    adminApi.voidInvoice(invoiceId, reason),
  );
