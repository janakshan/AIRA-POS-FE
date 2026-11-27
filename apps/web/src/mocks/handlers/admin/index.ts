import { adminAnnouncementHandlers } from './announcements';
import { adminBillingHandlers } from './billing';
import { adminAuthHandlers } from './auth';
import { adminTenantHandlers } from './tenants';
import { adminSupportHandlers, adminUserHandlers } from './users';

/** ADM-* platform admin API (MSW until the backend has it; VITE_ADMIN_API). */
export const adminHandlers = [
  ...adminAuthHandlers,
  ...adminUserHandlers,
  ...adminSupportHandlers,
  ...adminAnnouncementHandlers,
  ...adminBillingHandlers,
  ...adminTenantHandlers,
];
