import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export interface SupportSessionInfo {
  userName: string;
  tenantName: string;
  endsAt: string;
}

interface SupportSessionState {
  session: SupportSessionInfo | null;
  start: (info: SupportSessionInfo) => void;
  clear: () => void;
}

/**
 * ADM support sign-in: this tab is a platform admin acting as a tenant user. Per tab
 * (sessionStorage), so the banner never shows in the user's own tabs.
 */
export const useSupportSession = create<SupportSessionState>()(
  persist(
    (set) => ({
      session: null,
      start: (session) => set({ session }),
      clear: () => set({ session: null }),
    }),
    { name: 'rbp.support-session', storage: createJSONStorage(() => sessionStorage) },
  ),
);
