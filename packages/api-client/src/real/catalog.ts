import type {
  CategoryListParams,
  CategoryTreeParams,
  CreateCategoryRequest,
  CreateProductRequest,
  KitchenStation,
  LocationProductListParams,
  ProductListParams,
  UpdateCategoryRequest,
  UpdateLocationProductRequest,
  UpdateProductRequest,
  UpdateQuickPadLayoutRequest,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import {
  asPage,
  compact,
  enc,
  fetchAllPages,
  orNull,
  p,
  unsupported,
  type Client,
  type Row,
} from './http';
import {
  descendantIds,
  toCategory,
  toCategoryTree,
  toLocationProduct,
  toProduct,
  toProductBody,
  TILE_COLUMNS_KEY,
  TAP_ADDS_MORE_KEY,
  TILE_SHADE_KEY,
  TILE_COLOURS_KEY,
  PRODUCT_COLOR_PREFIX,
  toQuickPad,
} from './mappers/catalog';

export function realCatalog(client: Client, ctx: RealContext) {
  const listCategories = async (signal?: AbortSignal) =>
    (await client.get<Row[]>(p('/catalog/categories'), { signal })).map(toCategory);

  const listAllProducts = async (
    query: { search?: string; isActive?: boolean; categoryId?: string } = {},
    signal?: AbortSignal,
  ) =>
    (
      await fetchAllPages((page, pageSize) =>
        client.get<{ items: Row[]; total: number }>(p('/catalog/products'), {
          query: { ...query, page, pageSize },
          signal,
        }),
      )
    ).map(toProduct);

  /** Stock levels at one location (BE-GAP B11: the list ignores `locationId`). */
  const stockLevels = async (locationId: string, signal?: AbortSignal) => {
    const rows = await fetchAllPages((page, pageSize) =>
      client.get<{ items: Row[]; hasMore: boolean }>(p('/inventory'), {
        query: { page, pageSize },
        signal,
      }),
    ).catch(() => [] as Row[]);
    return new Map(
      rows.filter((r) => r.locationId === locationId).map((r) => [r.productId as string, r]),
    );
  };

  const currentLocation = (locationId?: string) =>
    locationId ?? ctx.me?.currentLocation?.id ?? unsupported('A location');

  const categoryBody = (body: CreateCategoryRequest | UpdateCategoryRequest) =>
    compact({
      code: body.code,
      name: body.name,
      nameTranslations: body.nameTranslations,
      color: body.color,
      imageUrl: body.imageUrl ?? undefined,
      parentId: body.parentId ?? undefined,
      sortOrder: body.sortOrder,
    });

  /** Last menu page per location / page, with its ETag (FRONTEND_TICKET_PERF_09). */
  const menuPages = new Map<string, { etag: string; body: { items: Row[]; hasMore: boolean } }>();

  const locationRow = (productId: string, locationId: string, signal?: AbortSignal) =>
    orNull(
      client.get<Row>(p(`/catalog/products/${enc(productId)}/locations/${enc(locationId)}`), {
        signal,
      }),
    );

  const catalog: RbpApi['catalog'] = {
    categories: {
      list: async (params: CategoryListParams = {}, signal?: AbortSignal) => {
        const search = params.search?.toLowerCase();
        const items = (await listCategories(signal)).filter((c) => {
          if (params.active !== undefined && c.isActive !== params.active) return false;
          if (params.parentId === 'root' && c.parentId !== null) return false;
          if (params.parentId && params.parentId !== 'root' && c.parentId !== params.parentId)
            return false;
          if (search && !`${c.name} ${c.code}`.toLowerCase().includes(search)) return false;
          return true;
        });
        items.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
        return asPage(items, params.page ?? 1, params.pageSize ?? 25);
      },
      tree: async (params: CategoryTreeParams = {}, signal?: AbortSignal) => {
        const [categories, products] = await Promise.all([
          listCategories(signal),
          params.counts === false ? [] : listAllProducts({}, signal),
        ]);
        const tree = toCategoryTree(categories, products);
        return params.active === undefined
          ? tree
          : tree.filter((c) => c.isActive === params.active);
      },
      create: async (body: CreateCategoryRequest) =>
        toCategory(await client.post<Row>(p('/catalog/categories'), categoryBody(body))),
      update: async (id: string, body: UpdateCategoryRequest) => {
        // BE-GAP B14: categories can't be switched off.
        const data = categoryBody(body);
        if (Object.keys(data).length === 0 && body.isActive !== undefined) {
          unsupported('Deactivating a category');
        }
        return toCategory(await client.patch<Row>(p(`/catalog/categories/${enc(id)}`), data));
      },
    },
    products: {
      list: async (params: ProductListParams = {}, signal?: AbortSignal) => {
        const query = compact({ search: params.search || undefined, isActive: params.active });
        if (params.categoryId) {
          // The backend matches one category; the frontend means it and everything below it.
          const ids = descendantIds(await listCategories(signal), params.categoryId);
          const items = (await listAllProducts(query, signal)).filter((x) => ids.has(x.categoryId));
          return asPage(items, params.page ?? 1, params.pageSize ?? 25);
        }
        const res = await client.get<{
          items: Row[];
          page: number;
          pageSize: number;
          total: number;
        }>(p('/catalog/products'), {
          query: { ...query, page: params.page, pageSize: Math.min(params.pageSize ?? 25, 100) },
          signal,
        });
        return { ...res, items: res.items.map(toProduct) };
      },
      get: async (id: string, signal?: AbortSignal) =>
        toProduct(await client.get<Row>(p(`/catalog/products/${enc(id)}`), { signal })),
      create: async (body: CreateProductRequest) =>
        toProduct(
          await client.post<Row>(p('/catalog/products'), { kind: 'ITEM', ...toProductBody(body) }),
        ),
      update: async (id: string, body: UpdateProductRequest) =>
        toProduct(await client.patch<Row>(p(`/catalog/products/${enc(id)}`), toProductBody(body))),
    },
    locationProducts: {
      // One call returns every active product with its row (defaults when it has none) and stock.
      list: async (params: LocationProductListParams = {}, signal?: AbortSignal) => {
        const locationId = currentLocation(params.locationId);
        const rows = await fetchAllPages(async (page, pageSize) => {
          // FRONTEND_TICKET_PERF_09 (backend PERF-06): the till's menu asks "changed since this
          // copy?" with the page's ETag; 304 = nothing changed (no body, ~3 ms instead of the whole
          // menu). The ETag follows stock, so a sale anywhere still brings the new counts. The till
          // takes the lean rows (fields=pos); the management screens (`all`) keep every field.
          const key = `${locationId}|${params.all ? 'all' : 'pos'}|${page}|${pageSize}`;
          const kept = menuPages.get(key);
          let etag: string | null = null;
          const body = await client.get<{ items: Row[]; hasMore: boolean } | undefined>(
            p(`/catalog/locations/${enc(locationId)}/products`),
            {
              query: {
                page,
                pageSize,
                include: 'stock',
                enabled: params.all ? undefined : true,
                fields: params.all ? undefined : 'pos',
              },
              signal,
              ifNoneMatch: kept?.etag,
              onResponse: (r) => {
                etag = r.etag;
              },
            },
          );
          if (body === undefined && kept) return kept.body;
          if (body && etag) menuPages.set(key, { etag, body });
          else menuPages.delete(key);
          return body ?? { items: [], hasMore: false };
        });
        const all = rows
          .filter((r) => (r.product?.kind ?? 'ITEM') === 'ITEM')
          .map((r) =>
            toLocationProduct(
              toProduct(r.product),
              locationId,
              r,
              r.onHand == null ? undefined : r,
            ),
          );
        return params.all ? all : all.filter((x) => x.enabled);
      },
      update: async (productId: string, locationId: string, body: UpdateLocationProductRequest) => {
        const [product, existing] = await Promise.all([
          client.get<Row>(p(`/catalog/products/${enc(productId)}`)).then(toProduct),
          locationRow(productId, locationId),
        ]);
        const row = await client.put<Row>(
          p(`/catalog/products/${enc(productId)}/locations/${enc(locationId)}`),
          compact({
            enabled: body.enabled ?? existing?.enabled ?? false,
            isAvailable: body.isAvailable,
            stockNote: body.stockNote ?? undefined,
            // null = "No station" on purpose; left out = unchanged (on a product's first setup the
            // server then picks the location's default station, backend 2c0b5e5).
            stationId: body.stationId,
            serviceCharge: body.serviceCharge,
          }),
        );
        const levels = await stockLevels(locationId);
        return toLocationProduct(product, locationId, row, levels.get(productId));
      },
    },
    prices: {
      // BE-GAP B13: no price matrix endpoints.
      matrix: async () => unsupported('The price matrix'),
      update: async () => unsupported('Changing prices in bulk'),
    },
    quickPad: {
      // BE-GAP B13: the backend only returns an exact match; resolve device → location → default.
      get: async (locationId: string, deviceId?: string | null, signal?: AbortSignal) => {
        const read = (device?: string | null) =>
          orNull(
            client.get<Row>(p(`/catalog/quick-pad/${enc(locationId)}`), {
              query: { deviceId: device ?? undefined },
              signal,
            }),
          );
        const own = deviceId ? await read(deviceId) : null;
        if (own) return toQuickPad(own, locationId, deviceId ?? null, 'device');
        const shared = await read(null);
        if (shared) return toQuickPad(shared, locationId, deviceId ?? null, 'location');
        const categories = await listCategories(signal);
        const tree = toCategoryTree(categories, []);
        return toQuickPad(
          { categoryOrder: tree.map((c) => c.id) },
          locationId,
          deviceId ?? null,
          'default',
        );
      },
      update: async (
        locationId: string,
        body: UpdateQuickPadLayoutRequest,
        deviceId?: string | null,
      ) => {
        const row = await client.put<Row>(
          p(`/catalog/quick-pad/${enc(locationId)}`),
          compact({
            categoryOrder: body.categoryOrder,
            // BE-GAP: no tile-shade / items-per-row fields; kept in the categoryColors JSON
            // (A-315, A-316), as are per-item colours under `p:<productId>` (A-317). No
            // items-per-row key = Auto.
            categoryColors: {
              ...body.categoryColors,
              ...(body.tileShade ? { [TILE_SHADE_KEY]: body.tileShade } : {}),
              // Soft is the default, so only Bright / Colourful is stored (A-415).
              ...(body.tileColours && body.tileColours !== 'soft'
                ? { [TILE_COLOURS_KEY]: body.tileColours }
                : {}),
              ...(body.tileColumns ? { [TILE_COLUMNS_KEY]: String(body.tileColumns) } : {}),
              ...(body.tapAddsMore ? { [TAP_ADDS_MORE_KEY]: '1' } : {}),
              ...Object.fromEntries(
                Object.entries(body.productColors ?? {}).map(([id, color]) => [
                  `${PRODUCT_COLOR_PREFIX}${id}`,
                  color,
                ]),
              ),
            },
            productOrder: body.productOrder,
            deviceId: deviceId ?? undefined,
          }),
        );
        // BE-GAP B20: the location layout (deviceId NULL) is never updated: the upsert looks it up
        // with deviceId '' and inserts a new row each time, while GET keeps returning the oldest.
        // Read it back so a lost save shows as an error instead of "Saved".
        if (!deviceId) {
          const stored = await orNull(
            client.get<Row>(p(`/catalog/quick-pad/${enc(locationId)}`), { query: {} }),
          );
          if (stored?.id !== row?.id) {
            unsupported(
              'Saving the Quick Pad layout for all devices',
              'The server stored a new copy but still returns the old layout (BE-GAP B20).',
            );
          }
        }
        return toQuickPad(row, locationId, deviceId ?? null, deviceId ? 'device' : 'location');
      },
      resetDevice: async () => unsupported('Resetting a device layout'),
    },
    kitchenStations: {
      list: (locationId: string, signal?: AbortSignal) =>
        client.get<KitchenStation[]>(p('/catalog/kitchen-stations'), {
          query: { locationId },
          signal,
        }),
    },
  };

  return { catalog, listCategories, listAllProducts, stockLevels };
}
