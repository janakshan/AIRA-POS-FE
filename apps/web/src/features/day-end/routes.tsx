import type { RouteObject } from 'react-router';

/** POS-014 Day end (lazy), keyed by nav item. */
export const dayEndRoutes: Record<string, RouteObject[]> = {
  dayEnd: [
    {
      index: true,
      lazy: async () => ({
        Component: (await import('./pages/day-end-page')).DayEndPage,
      }),
    },
  ],
};
