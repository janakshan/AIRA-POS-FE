import type { MeResponse } from '@rbp/types';

/**
 * Session facts some adapters need (currency, business name, location) without asking the
 * server every time. Filled by `/me`, login and refresh; cleared on logout.
 */
export interface RealContext {
  me: MeResponse | null;
  currency: string;
}

export const createRealContext = (): RealContext => ({ me: null, currency: 'LKR' });

export function rememberMe(ctx: RealContext, me: MeResponse | null) {
  ctx.me = me;
  if (me?.tenant?.currency) ctx.currency = me.tenant.currency;
}
