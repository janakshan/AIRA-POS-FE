import type { MeResponse, UiMode } from '@rbp/types';

export type UiModeSource = 'session' | 'staff' | 'device' | 'shop' | 'default';

export interface ResolvedUiMode {
  mode: UiMode;
  /** Which level decided it (shown in Settings so admins know why a till looks the way it does). */
  source: UiModeSource;
}

/**
 * Screen style for this login on this till:
 * session override (supervisor "switch for now") → staff choice (only while the business allows
 * it) → till override (SET-005) → shop default (SET-001) → modern.
 */
export function resolveUiMode(
  me: Pick<MeResponse, 'tenant' | 'tenantUser' | 'device'> | undefined,
  sessionOverride: UiMode | null = null,
): ResolvedUiMode {
  if (sessionOverride) return { mode: sessionOverride, source: 'session' };
  if (!me) return { mode: 'modern', source: 'default' };
  const branding = me.tenant.branding;
  if (branding.allowStaffUiChoice && me.tenantUser.uiMode) {
    return { mode: me.tenantUser.uiMode, source: 'staff' };
  }
  if (me.device?.uiMode) return { mode: me.device.uiMode, source: 'device' };
  if (branding.uiMode) return { mode: branding.uiMode, source: 'shop' };
  return { mode: 'modern', source: 'default' };
}
