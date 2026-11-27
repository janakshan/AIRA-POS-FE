import type { DevDemoAccount } from '@rbp/types';

/**
 * Logins on the shared test server, listed on the login page in real mode when
 * VITE_SHOW_TEST_LOGINS=true (customer demos). Keep in step with the server's users; the
 * Penizula login was created by the old Venmean import (since removed).
 */
const PASSWORD = 'demo1234';
const PILOT = 'Pilot Foods & Bakery';

export const TEST_MANAGER_PIN = '2222';

/** Every test-server login; the login page lists only SHOWN (TEST_LOGINS). */
export const ALL_TEST_LOGINS: DevDemoAccount[] = [
  { email: 'admin@pilot.demo', displayName: 'Super Admin', roleName: 'Owner' },
  { email: 'owner@pilot.demo', displayName: 'Vageesan', roleName: 'Owner' },
  { email: 'manager@pilot.demo', displayName: 'Suresh Perera', roleName: 'Manager' },
  { email: 'cashier@pilot.demo', displayName: 'Fathima Nizar', roleName: 'Restaurant Cashier' },
  { email: 'vageesan@penizula.demo', displayName: 'Vageesan', roleName: 'Manager' },
  { email: 'waiter@pilot.demo', displayName: 'Kasun Silva', roleName: 'Waiter' },
  { email: 'kitchen@pilot.demo', displayName: 'Arun Kumar', roleName: 'Kitchen' },
  { email: 'rider@pilot.demo', displayName: 'Sameera Bandara', roleName: 'Delivery Rider' },
].map((a) => ({ ...a, tenantName: PILOT, password: PASSWORD }));

/** Listed on the login page for now: the owner only. Add emails here to show more. */
const SHOWN = new Set(['owner@pilot.demo']);

export const TEST_LOGINS = ALL_TEST_LOGINS.filter((a) => SHOWN.has(a.email));
