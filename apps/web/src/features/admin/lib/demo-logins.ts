/** Seeded platform admin logins (mocks/db/seed.ts), shown on the gate while /admin runs on demo data. */
export const DEMO_ADMIN_LOGINS = [
  { email: 'admin@rbp.demo', role: 'Super admin' },
  { email: 'support@rbp.demo', role: 'Support' },
  { email: 'viewer@rbp.demo', role: 'Read only' },
] as const;

export const DEMO_ADMIN_PASSWORD = 'demo1234';

export const ROLE_LABELS = {
  SUPER_ADMIN: 'Super admin',
  SUPPORT: 'Support',
  READ_ONLY: 'Read only',
} as const;
