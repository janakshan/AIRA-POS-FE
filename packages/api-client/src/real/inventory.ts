import type {
  CreateStockAdjustmentRequest,
  InventoryListParams,
  InventoryItemDetail,
  SetMinStockRequest,
  StockAdjustment,
  StockAdjustmentListParams,
  StockLevel,
  StockMovement,
  StockMovementListParams,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import {
  asPage,
  compact,
  enc,
  fetchAllPages,
  flatVerification,
  iso,
  p,
  unsupported,
  type Client,
  type Row,
} from './http';
import { stockStatus } from './mappers/catalog';

type Page = { items: Row[]; total: number; page: number; pageSize: number };

export function toStockMovement(row: Row): StockMovement {
  return {
    id: row.id,
    productId: row.productId,
    productName: row.productName,
    productCode: row.productCode,
    unit: row.unit,
    locationId: row.locationId,
    type: row.type,
    quantity: row.quantity,
    balanceAfter: row.balanceAfter,
    reference: {
      kind: row.referenceKind,
      id: row.referenceId ?? null,
      number: row.referenceNumber ?? null,
    },
    ...(row.reasonCode
      ? {
          reason: {
            code: row.reasonCode,
            label: row.reasonLabel ?? row.reasonCode,
            ...(row.reasonComment ? { comment: row.reasonComment } : {}),
          },
        }
      : {}),
    ...(row.approvedBy ? { approvedBy: row.approvedBy } : {}),
    ...(row.note ? { note: row.note } : {}),
    createdBy: row.createdBy,
    at: iso(row.at),
  };
}

function toAdjustment(row: Row): StockAdjustment {
  return {
    id: row.id,
    number: row.number,
    productId: row.productId,
    productName: row.productName ?? row.product?.name ?? '',
    unit: row.unit,
    locationId: row.locationId,
    kind: row.kind,
    quantity: row.quantity,
    before: row.before,
    after: row.after,
    movementId: row.movementId,
    reason: {
      code: row.reasonCode,
      label: row.reasonLabel ?? row.reasonCode,
      ...(row.reasonComment ? { comment: row.reasonComment } : {}),
    },
    approvedBy: row.approvedBy,
    createdBy: row.createdBy,
    at: iso(row.at),
  };
}

export function realInventory(
  client: Client,
  ctx: RealContext,
  /** Each product's category, and whether it keeps stock (dishes don't: they're left out). */
  productsOf: (
    signal?: AbortSignal,
  ) => Promise<Map<string, { categoryId: string; trackStock: boolean }>>,
) {
  /** Every stock level the user can see (BE-GAP B11: the list ignores its filters). */
  const allLevels = async (signal?: AbortSignal): Promise<StockLevel[]> => {
    const [rows, products] = await Promise.all([
      fetchAllPages((page, pageSize) =>
        client.get<{ items: Row[]; hasMore: boolean }>(p('/inventory'), {
          query: { page, pageSize },
          signal,
        }),
      ),
      productsOf(signal),
    ]);
    return rows
      .filter((r) => r.product?.stockUnit && products.get(r.productId)?.trackStock !== false)
      .map((r): StockLevel => ({
        productId: r.productId,
        code: r.product?.code ?? '',
        name: r.product?.name ?? '',
        unit: r.product?.stockUnit ?? 'pcs',
        categoryId: products.get(r.productId)?.categoryId ?? '',
        locationId: r.locationId,
        onHand: r.onHand,
        minStock: r.minStock,
        status: stockStatus(r.onHand, r.minStock),
        lastMovementAt: r.lastMovementAt ? iso(r.lastMovementAt) : null,
      }));
  };

  const here = () => ctx.me?.currentLocation?.id ?? null;

  const inventory: RbpApi['inventory'] = {
    list: async (params: InventoryListParams = {}, signal?: AbortSignal) => {
      const locationId = params.locationId ?? here();
      const search = params.search?.toLowerCase();
      const scoped = (await allLevels(signal)).filter(
        (l) => locationId === 'all' || !locationId || l.locationId === locationId,
      );
      const items = scoped
        .filter((l) => {
          if (params.status && l.status !== params.status) return false;
          if (params.categoryId && l.categoryId !== params.categoryId) return false;
          if (search && !`${l.name} ${l.code}`.toLowerCase().includes(search)) return false;
          return true;
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      return {
        ...asPage(items, params.page ?? 1, params.pageSize ?? 25),
        summary: {
          tracked: scoped.length,
          low: scoped.filter((l) => l.status === 'LOW').length,
          out: scoped.filter((l) => l.status === 'OUT').length,
        },
      };
    },
    get: async (productId: string, signal?: AbortSignal): Promise<InventoryItemDetail> => {
      const levels = (await allLevels(signal)).filter((l) => l.productId === productId);
      const first = levels[0];
      if (!first) unsupported('Stock for this item');
      // BE-GAP B9: the detail endpoint fails on BigInt `seq`; movements come from the ledger.
      const recent = await client
        .get<Page>(p('/inventory/movements'), {
          query: { productId, page: 1, pageSize: 20 },
          signal,
        })
        .then((res) => res.items.filter((r) => r.productId === productId).map(toStockMovement))
        .catch(() => [] as StockMovement[]);
      return {
        productId,
        code: first.code,
        name: first.name,
        unit: first.unit,
        categoryId: first.categoryId,
        levels,
        recent,
      };
    },
    lowStock: async (signal?: AbortSignal) => {
      const locationId = here();
      return (await allLevels(signal)).filter(
        (l) => (!locationId || l.locationId === locationId) && l.status !== 'OK',
      );
    },
    setMinStock: async (productId: string, locationId: string, body: SetMinStockRequest) => {
      await client.patch(p(`/inventory/${enc(productId)}/levels/${enc(locationId)}`), {
        minStock: body.minStock,
      });
      const level = (await allLevels()).find(
        (l) => l.productId === productId && l.locationId === locationId,
      );
      return level ?? unsupported('Reading the stock level');
    },
  };

  const stockMovements: RbpApi['stockMovements'] = {
    // BE-GAP B9/B18: filters are ignored and `seq` (BigInt) currently makes this fail.
    list: async (params: StockMovementListParams = {}, signal?: AbortSignal) => {
      const res = await client.get<Page>(p('/inventory/movements'), {
        query: compact({
          productId: params.productId,
          locationId: params.locationId,
          type: params.type,
          from: params.from,
          page: params.page,
          pageSize: params.pageSize,
        }),
        signal,
      });
      return { ...res, items: res.items.map(toStockMovement) };
    },
  };

  const stockAdjustments: RbpApi['stockAdjustments'] = {
    list: async (params: StockAdjustmentListParams = {}, signal?: AbortSignal) => {
      const res = await client.get<Page>(p('/inventory/adjustments'), {
        query: compact({
          locationId: params.locationId,
          page: params.page,
          pageSize: params.pageSize,
        }),
        signal,
      });
      return { ...res, items: res.items.map(toAdjustment) };
    },
    create: async (body: CreateStockAdjustmentRequest) =>
      toAdjustment(
        await client.post<Row>(p('/inventory/adjustments'), {
          productId: body.productId,
          locationId: body.locationId,
          kind: body.kind,
          quantity: body.quantity,
          ...flatVerification(body.verification),
        }),
      ),
  };

  const stockTransfers: RbpApi['stockTransfers'] = {
    list: async () => unsupported('Stock transfers'),
    get: async () => unsupported('Stock transfers'),
    create: async () => unsupported('Stock transfers'),
    receive: async () => unsupported('Stock transfers'),
    cancel: async () => unsupported('Stock transfers'),
  };

  return { inventory, stockMovements, stockAdjustments, stockTransfers };
}
