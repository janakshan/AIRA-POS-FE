import { http, HttpResponse } from 'msw';
import { adminHandlers } from './admin';
import { auditHandlers } from './audit';
import { authHandlers } from './auth';
import { catalogHandlers } from './catalog';
import { customerHandlers } from './customers';
import { dashboardHandlers } from './dashboard';
import { dayEndHandlers } from './day-end';
import { deliveryHandlers } from './delivery';
import { devHandlers } from './dev';
import { identityHandlers } from './identity';
import { orderHandlers } from './orders';
import { posHandlers } from './pos';
import { restaurantHandlers } from './restaurant';
import { inventoryHandlers } from './inventory';
import { purchasingHandlers } from './purchasing';
import { productionHandlers } from './production';
import { recipeHandlers } from './recipes';
import { reportHandlers } from './reports';
import { settingsHandlers } from './settings';
import { settingsSystemHandlers } from './settings-system';
import { staffHandlers } from './staff';
import { createSyncHandlers } from './sync';
import { wholesaleHandlers } from './wholesale';

export const handlers = [
  // A-379: no published build in mock mode or tests, so no "new version" banner.
  http.get('*/version.json', () => new HttpResponse(null, { status: 404 })),
  ...adminHandlers,
  ...authHandlers,
  ...identityHandlers,
  ...auditHandlers,
  ...catalogHandlers,
  ...customerHandlers,
  ...dashboardHandlers,
  ...posHandlers,
  ...orderHandlers,
  ...restaurantHandlers,
  ...deliveryHandlers,
  ...staffHandlers,
  ...dayEndHandlers,
  ...reportHandlers,
  ...settingsHandlers,
  ...settingsSystemHandlers,
  ...inventoryHandlers,
  ...purchasingHandlers,
  ...recipeHandlers,
  ...productionHandlers,
  ...wholesaleHandlers,
  ...devHandlers,
];

// Offline selling: the snapshot is put together from the handlers above.
handlers.push(...createSyncHandlers(() => handlers));
