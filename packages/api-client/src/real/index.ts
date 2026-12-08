import type { ApiClient } from '../client';
import { createRbpApi, type RbpApi } from '../endpoints';
import { realCatalog } from './catalog';
import { createRealContext } from './context';
import { realTillReports } from './day-end';
import { realCustomers } from './customers';
import { withNormalizedErrors } from './errors';
import { realIdentity } from './identity';
import { realInventory } from './inventory';
import { realOrders } from './orders';
import { realReports } from './reports';
import { realSettings } from './settings';
import { realStaff } from './staff';
import { realSync } from './sync';

/**
 * The same API the screens use, served by the real backend (`pos_backend`). Paths and shapes
 * differ from the contract the mocks follow, so each group translates requests and responses.
 * Workarounds for backend gaps are tagged `BE-GAP Bn`.
 *
 * Groups the backend doesn't have yet (purchasing, ingredients, recipes, production, wholesale,
 * transfers, pricing, attendance, roster, food allowance, staff report) use the contract paths;
 * their screens show Needs API in real mode, so nothing calls them.
 */
export function createRealApi(rawClient: ApiClient): RbpApi {
  const client = withNormalizedErrors(rawClient);
  const ctx = createRealContext();
  const base = createRbpApi(client);

  const identity = realIdentity(client, ctx, base);
  const { catalog, listCategories, listAllProducts } = realCatalog(client, ctx);
  const stockProducts = async (signal?: AbortSignal) =>
    new Map(
      (await listAllProducts({}, signal)).map((x) => [
        x.id as string,
        { categoryId: x.categoryId as string, trackStock: x.trackStock !== false },
      ]),
    );

  const real: RbpApi = {
    ...base,
    ...identity,
    catalog,
    ...realOrders(client, ctx),
    ...realCustomers(client, ctx),
    ...realInventory(client, ctx, stockProducts),
    ...realStaff(client, ctx),
    ...realTillReports(client, ctx),
    ...realSettings(client, ctx, { listCategories, listAllProducts }),
    ...realReports(client, ctx, {
      products: (signal) =>
        listAllProducts({}, signal).then((list) =>
          list.map((x) => ({ id: x.id, name: x.name, categoryId: x.categoryId })),
        ),
      categories: listCategories,
    }),
  };
  return { ...real, ...realSync(client, ctx, real) };
}
