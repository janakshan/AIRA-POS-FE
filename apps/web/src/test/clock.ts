import { vi } from 'vitest';

/**
 * Every unit test starts at the same moment: Monday 16 Nov 2026, 12:00 in Colombo (06:30 UTC,
 * the same calendar day in UTC). The mock seed builds "today", "this month" and open shifts from
 * the clock, so a run after midnight (when the Colombo and UTC dates differ) or on another
 * weekday got other data and some tests failed. A Monday keeps the staff seed's late and absent
 * days (staff-seed.ts, "days back") off Sundays, when nobody is rostered.
 * Only Date is faked and it keeps ticking, so timers and waits behave as usual. Listed first in
 * setupFiles: it must run before the seed.
 */
export const TEST_NOW = new Date('2026-11-16T06:30:00.000Z');

vi.useFakeTimers({ now: TEST_NOW, toFake: ['Date'], shouldAdvanceTime: true });
