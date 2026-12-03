import type { ColourPalette, LanguageCode, ModernTheme, UiMode } from '@rbp/types';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { safeJsonStorage } from '@/lib/storage';

export type ThemeMode = 'light' | 'dark' | 'system';
/** On-screen ABC keyboard on this till (A-355). Auto: on touch screens until a real keyboard types. */
export type TouchKeyboardMode = 'auto' | 'always' | 'off';

interface UiState {
  sidebarCollapsed: boolean;
  theme: ThemeMode;
  /** User-chosen language. null = follow tenant default. */
  language: LanguageCode | null;
  showScreenIds: boolean;
  showQueryDevtools: boolean;
  /** Screen style this till last resolved to; used before /me loads (login, reload). */
  lastUiMode: UiMode;
  /** Shop colours this till last resolved to; used before /me loads (login, reload). */
  lastPalette: ColourPalette;
  /** Modern theme this till last resolved to; used before /me loads (login, reload). */
  lastModernTheme: ModernTheme;
  /**
   * Real API: list only the modules the server serves. Off (default) shows every module, the
   * unconnected ones marked "Needs API" (they open an info page).
   */
  onlyConnected: boolean;
  touchKeyboard: TouchKeyboardMode;
  toggleSidebar: () => void;
  setTheme: (theme: ThemeMode) => void;
  setLanguage: (language: LanguageCode | null) => void;
  setShowScreenIds: (show: boolean) => void;
  setShowQueryDevtools: (show: boolean) => void;
  setLastUiMode: (mode: UiMode) => void;
  setLastPalette: (palette: ColourPalette) => void;
  setLastModernTheme: (theme: ModernTheme) => void;
  setOnlyConnected: (only: boolean) => void;
  setTouchKeyboard: (mode: TouchKeyboardMode) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      theme: 'light',
      language: null,
      showScreenIds: false,
      showQueryDevtools: false,
      lastUiMode: 'modern',
      lastPalette: 'semantic',
      lastModernTheme: 'blue',
      onlyConnected: false,
      touchKeyboard: 'auto',
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setTheme: (theme) => set({ theme }),
      setLanguage: (language) => set({ language }),
      setShowScreenIds: (showScreenIds) => set({ showScreenIds }),
      setShowQueryDevtools: (showQueryDevtools) => set({ showQueryDevtools }),
      setLastUiMode: (lastUiMode) => set({ lastUiMode }),
      setLastPalette: (lastPalette) => set({ lastPalette }),
      setLastModernTheme: (lastModernTheme) => set({ lastModernTheme }),
      setOnlyConnected: (onlyConnected) => set({ onlyConnected }),
      setTouchKeyboard: (touchKeyboard) => set({ touchKeyboard }),
    }),
    {
      name: 'rbp.ui',
      storage: safeJsonStorage,
      version: 3,
      migrate: (persisted, version) => {
        const state = persisted as Partial<UiState>;
        // v0 defaulted to 'system'; move those users onto the new light default once.
        if (version < 1 && state.theme === 'system') state.theme = 'light';
        // v1 defaulted Classic to the original colours; move tills onto "by meaning" once.
        const legacy = state as Partial<UiState> & { classicPalette?: ColourPalette };
        if (version < 2) legacy.classicPalette = 'semantic';
        // v2 kept colours per till; they are now a shop setting. Seed the first paint from the old choice.
        if (version < 3) {
          legacy.lastPalette = legacy.classicPalette ?? 'semantic';
          delete legacy.classicPalette;
        }
        return state as UiState;
      },
    },
  ),
);
