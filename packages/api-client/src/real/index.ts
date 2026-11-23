import type { ApiClient } from '../client';
import { createRbpApi, type RbpApi } from '../endpoints';
import { realCatalog } from './catalog';
import { createRealContext } from './context';
import { realCustomers } from './customers';
import { withNormalizedErrors } from './errors';
import { realIdentity } from './identity';
import { realInventory } from './inventory';
import { realOrders } from './orders';
import { realReports } from './reports';
import { realSettings } from './settings';
import { realStaff } from './staff';

/**
 * The same API the screens use, served by the real backend (`pos_backend`). Paths and shapes
 * differ from the contract the mocks follow, so each group translates requests and responses.
 * Workarounds for backend gaps are tagged `BE-GAP Bn`.
 *
 * Groups the backend doesn't have yet (purchasing, recipes, production, wholesale, transfers,
 * pricing, attendance, roster, food allowance, staff report, charge settings) are served by
 * `demo` when given (the built-in demo data), else by the contract paths.
 */
export function createRealApi(rawClient: ApiClient, demo?: RbpApi): RbpApi {
  const client = withNormalizedErrors(rawClient);
  const ctx = createRealContext();
  const base = createRbpApi(client);

  const identity = realIdentity(client, ctx, base);
  const { catalog, listCategories, listAllProducts } = realCatalog(client, ctx);
  const productCategories = async (signal?: AbortSignal) =>
    new Map(
      (await listAllProducts({}, signal)).map((x) => [x.id as string, x.categoryId as string]),
    );

  const real: RbpApi = {
    ...base,
    ...identity,
    catalog,
    ...realOrders(client, ctx),
    ...realCustomers(client, ctx),
    ...realInventory(client, ctx, productCategories),
    ...realStaff(client, ctx),
    ...realSettings(client, ctx, { listCategories, listAllProducts }),
    ...realReports(client, ctx, {
      products: (signal) =>
        listAllProducts({}, signal).then((list) =>
          list.map((x) => ({ id: x.id, name: x.name, categoryId: x.categoryId })),
        ),
      categories: listCategories,
    }),
  };
  return demo ? withDemoModules(real, demo) : real;
}

/** The modules the backend lacks, taken from the demo API. */
function withDemoModules(real: RbpApi, demo: RbpApi): RbpApi {
  return {
    ...real,
    suppliers: demo.suppliers,
    purchaseOrders: demo.purchaseOrders,
    goodsReceipts: demo.goodsReceipts,
    ingredients: demo.ingredients,
    recipes: demo.recipes,
    preparedItems: demo.preparedItems,
    production: demo.production,
    wholesale: demo.wholesale,
    stockTransfers: demo.stockTransfers,
    catalog: { ...real.catalog, prices: demo.catalog.prices },
    staff: {
      ...real.staff,
      attendance: demo.staff.attendance,
      roster: demo.staff.roster,
      allowance: demo.staff.allowance,
    },
    reports: { ...real.reports, staff: demo.reports.staff },
    settings: { ...real.settings, charges: demo.settings.charges },
  };
}
