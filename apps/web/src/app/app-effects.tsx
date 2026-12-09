import { useEffect } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { brandPair } from '@/lib/brand-colour';
import { useMediaQuery } from '@/lib/use-media-query';
import { useAutoFullscreen } from '@/lib/use-auto-fullscreen';
import { useModernTheme } from '@/features/ui-mode/use-modern-theme';
import { usePalette } from '@/features/ui-mode/use-palette';
import { useUiMode } from '@/features/ui-mode/use-ui-mode';
import { useUiStore } from '@/stores/ui-store';
import i18n from './i18n';

/** Applies theme, screen style, tenant branding, language and full screen to the document. Renders nothing. */
export function AppEffects() {
  const theme = useUiStore((s) => s.theme);
  const language = useUiStore((s) => s.language);
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)');
  const { data: me } = useMe();

  useEffect(() => {
    const dark = theme === 'dark' || (theme === 'system' && prefersDark);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  }, [theme, prefersDark]);

  // Tenant branding: override the primary token (configuration, not tenant-specific code).
  const primary = me?.tenant.branding.primaryColor;
  useEffect(() => {
    const root = document.documentElement;
    if (primary) {
      const pair = brandPair(primary);
      root.style.setProperty('--primary', pair?.primary ?? primary);
      if (pair) root.style.setProperty('--primary-foreground', pair.text);
      else root.style.removeProperty('--primary-foreground');
    } else {
      root.style.removeProperty('--primary');
      root.style.removeProperty('--primary-foreground');
    }
  }, [primary]);

  // Screen style (Classic / Modern): tokens under [data-ui="classic"] restyle every screen.
  const { mode: uiMode } = useUiMode();
  const setLastUiMode = useUiStore((s) => s.setLastUiMode);
  useEffect(() => {
    document.documentElement.dataset.ui = uiMode;
    if (me) setLastUiMode(uiMode);
  }, [uiMode, me, setLastUiMode]);

  // Classic colours (Original / By meaning): tokens under [data-palette="semantic"] swap the palette.
  const palette = usePalette();
  const setLastPalette = useUiStore((s) => s.setLastPalette);
  useEffect(() => {
    document.documentElement.dataset.palette = palette;
    if (me) setLastPalette(palette);
  }, [palette, me, setLastPalette]);

  // Modern colour theme: tokens under [data-accent] recolour the main colour and side menu.
  const modernTheme = useModernTheme();
  const setLastModernTheme = useUiStore((s) => s.setLastModernTheme);
  useEffect(() => {
    document.documentElement.dataset.accent = modernTheme;
    if (me) setLastModernTheme(modernTheme);
  }, [modernTheme, me, setLastModernTheme]);

  // Language: user choice → tenant default → English. (Location/device overrides come later.)
  // A personal choice the business has since turned off falls back to its default (SET-009).
  const allowed = !language || !me || me.tenant.languages.includes(language);
  const effectiveLanguage = (allowed ? language : null) ?? me?.tenant.defaultLanguage ?? 'en';
  useEffect(() => {
    if (i18n.language !== effectiveLanguage) void i18n.changeLanguage(effectiveLanguage);
    document.documentElement.lang = effectiveLanguage;
  }, [effectiveLanguage]);

  // Till-style full screen on the first tap after opening; the user can leave it any time.
  useAutoFullscreen();

  return null;
}
