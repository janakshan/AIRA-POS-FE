import type { UiMode } from '@rbp/types';
import { create } from 'zustand';

interface UiModeOverrideState {
  /** Supervisor "switch for this session" (support visits); gone on reload or sign-out. */
  override: UiMode | null;
  setOverride: (mode: UiMode | null) => void;
}

export const useUiModeOverride = create<UiModeOverrideState>()((set) => ({
  override: null,
  setOverride: (override) => set({ override }),
}));
