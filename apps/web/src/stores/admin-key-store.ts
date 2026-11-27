import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { env } from '@/lib/env';

/** The demo data's platform key (README). */
export const MOCK_ADMIN_KEY = 'demo-admin';

/** Demo admin sessions (`adm.…`) and the demo key are answered by the demo data. */
const isDemoKey = (key: string) => key === MOCK_ADMIN_KEY || key.startsWith('adm.');

interface AdminKeyState {
  key: string | null;
  setKey: (key: string) => void;
  lock: () => void;
}

/**
 * The platform admin key or session token (`X-Admin-Key`), typed in by the operator. Kept for
 * this browser tab only (sessionStorage) and never part of the bundle; "Sign out" clears it.
 */
export const useAdminKey = create<AdminKeyState>()(
  persist(
    (set) => ({
      key: null,
      setKey: (key) => set({ key }),
      lock: () => set({ key: null }),
    }),
    { name: 'rbp.admin-key', storage: createJSONStorage(() => sessionStorage) },
  ),
);

/**
 * Whether /admin is on the demo data right now. With VITE_ADMIN_API=mock (default) it is, unless
 * the operator unlocked with a key the demo doesn't know: that is the real server's key, so the
 * console talks to the server (list + create) and marks the rest Needs API.
 */
export function adminOnDemoData(key = useAdminKey.getState().key): boolean {
  if (env.adminApi !== 'mock') return false;
  return !key || isDemoKey(key);
}
