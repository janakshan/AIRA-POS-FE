import type {
  DashboardSummary,
  LocationDashboard,
  LocationSalesReport,
  OrderType,
  PaymentMethod,
  ProductSalesParams,
  ProductSalesReport,
  ReportParams,
  SalesFigures,
  SalesSummaryReport,
  StockReport,
  StockReportParams,
  VoidsReport,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import { compact, fetchAllPages, iso, money, p, unsupported, type Client, type Row } from './http';
import { stockStatus } from './mappers/catalog';
import { toOrder } from './mappers/order';

type Named = { id: string; name: string; categoryId?: string };

/** `from`/`to` as the backend's YYYY-MM-DD; default today. */
const dateOnly = (value?: string) => (value ? value.slice(0, 10) : undefined);
const today = () => new Date().toISOString().slice(0, 10);

/** Minutes the zone is ahead of UTC at `at` (Asia/Colombo → 330). */
function timeZoneOffsetMinutes(timeZone: string, at: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((x) => x.type === type)?.value ?? 0);
  const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

const shareBps = (part: number, whole: number) =>
  whole > 0 ? Math.round((part * 10000) / whole) : 0;

export function realReports(
  client: Client,
  ctx: RealContext,
  catalog: {
    products: (signal?: AbortSignal) => Promise<Named[]>;
    categories: (signal?: AbortSignal) => Promise<Named[]>;
  },
) {
  const m = (amount: number | undefined) => money(amount, ctx.currency);

  /** The backend's report query takes exactly these keys. */
  const reportQuery = (params: ReportParams) => {
    const from = dateOnly(params.from) ?? today();
    const to = dateOnly(params.to) ?? from;
    return { from, to, query: compact({ from, to, locationId: params.locationId }) };
  };

  /** A UTC hour-of-day from the server as the start of that hour on the business's clock. */
  const localHour = (utcHour: number, date: string) => {
    const offset = timeZoneOffsetMinutes(
      ctx.me?.tenant?.timezone || 'Asia/Colombo',
      new Date(`${date}T12:00:00Z`),
    );
    return ((((utcHour * 60 + offset) % 1440) + 1440) % 1440) / 60;
  };

  const locationIds = (params: ReportParams) =>
    (params.locationId
      ? [params.locationId]
      : (ctx.me?.locations.map((l) => l.id) ?? [])) as SalesSummaryReport['locationIds'];

  const sales = async (
    params: ReportParams = {},
    signal?: AbortSignal,
  ): Promise<SalesSummaryReport> => {
    const { from, to, query } = reportQuery(params);
    const r = await client.get<Row>(p('/reports/sales'), { query, signal });
    const s = r.summary ?? {};
    const orders: number = s.totalOrders ?? 0;
    const total: number = s.totalAmount ?? 0;
    const refunds = 0;
    const totals: SalesFigures = {
      gross: m(total + (s.discountTotal ?? 0)),
      discounts: m(s.discountTotal),
      charges: m((s.serviceChargeTotal ?? 0) + (s.chargesTotal ?? 0)),
      tax: m(s.taxTotal),
      sales: m(total),
      refunds: m(refunds),
      net: m(total - refunds),
      orders,
      items: 0,
      averageOrder: m(orders ? Math.round(total / orders) : 0),
    };
    return {
      from,
      to,
      locationIds: locationIds(params),
      totals,
      byDay: (r.byDay ?? []).map((d: Row) => ({
        date: String(d.day).slice(0, 10),
        net: m(d.amount),
        orders: d.count,
      })),
      // BE-GAP B13: the server buckets by the UTC hour of paidAt; move each bucket to the
      // business's clock (Asia/Colombo: UTC 09:00 → 14:30, so half-hour zones give 14.5).
      // Remove when the server buckets in local time (docs/qa/BACKEND_TICKET_REPORT_TIMEZONE.md).
      byHour: (r.byHour ?? [])
        .map((h: Row) => ({
          hour: localHour(Number(h.hour), from),
          net: m(h.amount),
          orders: h.count,
        }))
        .sort((a: { hour: number }, b: { hour: number }) => a.hour - b.hour),
      byPayment: (r.byPaymentMethod ?? []).map((x: Row) => ({
        method: x.method as PaymentMethod,
        sales: m(x.amount),
        refunds: m(0),
        net: m(x.amount),
        count: x.count,
      })),
      byType: (r.byOrderType ?? []).map((x: Row) => ({
        type: x.type as OrderType,
        net: m(x.amount),
        orders: x.count,
      })),
      // BE-GAP B13: no cashier breakdown, wholesale or staff-meal channels.
      byCashier: [],
      channels: {
        wholesale: { invoices: 0, total: m(0), credit: m(0), returns: m(0) },
        staffMeals: { meals: 0, value: m(0) },
      },
    };
  };

  const reports: RbpApi['reports'] = {
    sales,
    products: async (
      params: ProductSalesParams = {},
      signal?: AbortSignal,
    ): Promise<ProductSalesReport> => {
      const { from, to, query } = reportQuery(params);
      const [rows, products, categories] = await Promise.all([
        client.get<Row[]>(p('/reports/products'), { query, signal }),
        catalog.products(signal),
        catalog.categories(signal),
      ]);
      const categoryOf = new Map(products.map((x) => [x.id, x.categoryId ?? '']));
      const categoryName = new Map(categories.map((c) => [c.id, c.name]));
      const mapped = rows
        .map((r) => {
          const categoryId = categoryOf.get(r.productId) ?? '';
          return {
            productId: r.productId,
            code: r.productCode,
            name: r.productName,
            categoryId,
            categoryName: categoryName.get(categoryId) ?? '',
            sold: r.quantitySold,
            returned: r.quantityReturned,
            netQuantity: r.netQuantity,
            gross: m(r.grossAmount),
            discount: m(r.discountAmount),
            refunded: m(0),
            net: m(r.netAmount),
            shareBps: 0,
          };
        })
        .filter((r) => !params.categoryId || r.categoryId === params.categoryId);
      const net = mapped.reduce((sum, r) => sum + r.net.amount, 0);
      for (const r of mapped) r.shareBps = shareBps(r.net.amount, net);
      return {
        from,
        to,
        rows: mapped,
        totals: {
          sold: mapped.reduce((sum, r) => sum + r.sold, 0),
          returned: mapped.reduce((sum, r) => sum + r.returned, 0),
          gross: m(mapped.reduce((sum, r) => sum + r.gross.amount, 0)),
          discount: m(mapped.reduce((sum, r) => sum + r.discount.amount, 0)),
          net: m(net),
        },
        categories: categories.map((c) => ({ id: c.id, name: c.name })),
      };
    },
    locations: async (
      params: ReportParams = {},
      signal?: AbortSignal,
    ): Promise<LocationSalesReport> => {
      const { from, to, query } = reportQuery(params);
      const rows = await client.get<Row[]>(p('/reports/locations'), { query, signal });
      const net = rows.reduce((sum, r) => sum + (r.totalAmount ?? 0), 0);
      return {
        from,
        to,
        rows: rows.map((r) => ({
          locationId: r.locationId,
          name: r.locationName,
          channel: 'POS' as const,
          net: m(r.totalAmount),
          orders: r.totalOrders,
          averageOrder: m(r.totalOrders ? Math.round(r.totalAmount / r.totalOrders) : 0),
          discounts: m(0),
          refunds: m(0),
          shareBps: shareBps(r.totalAmount, net),
          byDay: (r.dailySeries ?? []).map((d: Row) => ({
            date: String(d.day).slice(0, 10),
            net: m(d.amount),
          })),
        })),
        totals: { net: m(net), orders: rows.reduce((sum, r) => sum + (r.totalOrders ?? 0), 0) },
      };
    },
    stock: async (params: StockReportParams = {}, signal?: AbortSignal): Promise<StockReport> => {
      const { from, to, query } = reportQuery(params);
      const [rows, products, categories] = await Promise.all([
        client.get<Row[]>(p('/reports/stock'), { query, signal }),
        catalog.products(signal),
        catalog.categories(signal),
      ]);
      const categoryOf = new Map(products.map((x) => [x.id, x.categoryId ?? '']));
      const mapped = rows
        .map((r) => {
          const status = stockStatus(r.closing, 0);
          return {
            productId: r.productId,
            code: r.productCode,
            name: r.productName,
            unit: r.unit,
            categoryId: categoryOf.get(r.productId) ?? '',
            locationId: r.locationId,
            opening: r.opening,
            // BE-GAP: only total in/out per item, not by movement type.
            received: r.in,
            produced: 0,
            returned: 0,
            sold: r.out,
            transferredOut: 0,
            wasted: 0,
            staffMeals: 0,
            usedInProduction: 0,
            adjusted: 0,
            closing: r.closing,
            onHandNow: r.closing,
            minStock: 0,
            status,
          };
        })
        .filter(
          (r) =>
            (!params.categoryId || r.categoryId === params.categoryId) &&
            (!params.status || r.status === params.status),
        );
      return {
        from,
        to,
        rows: mapped,
        totals: {
          wasted: 0,
          staffMeals: 0,
          received: mapped.reduce((sum, r) => sum + r.received, 0),
          sold: mapped.reduce((sum, r) => sum + r.sold, 0),
        },
        categories: categories.map((c) => ({ id: c.id, name: c.name })),
      };
    },
    // BE-GAP B10: the voids report's filters break its SQL; build it from cancelled/voided orders.
    voids: async (params: ReportParams = {}, signal?: AbortSignal): Promise<VoidsReport> => {
      const { from, to } = reportQuery(params);
      const load = (status: 'CANCELLED' | 'VOIDED') =>
        fetchAllPages(
          (page, pageSize) =>
            client.get<{ items: Row[]; total: number }>(p('/orders'), {
              query: {
                status,
                from: `${from}T00:00:00.000Z`,
                to: `${to}T23:59:59.999Z`,
                page,
                pageSize,
              },
              signal,
            }),
          5,
        );
      const [cancelledRows, voidedRows] = await Promise.all([load('CANCELLED'), load('VOIDED')]);
      const entry = (row: Row) => {
        const o = toOrder(row);
        return {
          orderId: o.id,
          orderNumber: o.number,
          locationId: o.locationId,
          at: o.cancellation?.at ?? o.createdAt,
          amount: o.totals.total,
          approvedBy: o.cancellation?.approvedBy.fullName ?? '',
          reason: o.cancellation?.reason.label ?? '',
          cashier: o.createdBy,
        };
      };
      const cancelled = cancelledRows.map(entry);
      const voided = voidedRows.map(entry);
      const all = [...cancelled, ...voided];
      const group = (key: (e: (typeof all)[number]) => string) => {
        const map = new Map<string, { count: number; amount: number }>();
        for (const e of all) {
          const g = map.get(key(e)) ?? { count: 0, amount: 0 };
          g.count += 1;
          g.amount += e.amount.amount;
          map.set(key(e), g);
        }
        return [...map].map(([name, g]) => ({ name, count: g.count, amount: m(g.amount) }));
      };
      const sum = (list: typeof all) => m(list.reduce((s, e) => s + e.amount.amount, 0));
      return {
        from,
        to,
        discounts: [],
        cancelled,
        voided,
        removedItems: [],
        refunds: [],
        byReason: group((e) => e.reason).map(({ name, ...rest }) => ({ reason: name, ...rest })),
        byApprover: group((e) => e.approvedBy),
        totals: {
          discounts: m(0),
          cancelled: sum(cancelled),
          voided: sum(voided),
          refunds: m(0),
          removedItems: 0,
        },
      };
    },
    staff: async () => unsupported('The staff report'),
  };

  const dashboard: RbpApi['dashboard'] = {
    summary: async (signal?: AbortSignal): Promise<DashboardSummary> => {
      const r = await client.get<Row>(p('/dashboard/summary'), { signal });
      return {
        asOf: new Date().toISOString(),
        salesToday: m(r.sales?.total),
        ordersToday: r.sales?.ordersCount ?? 0,
        averageOrderValue: m(r.sales?.avgOrder),
        openTables: r.openTables ?? 0,
        // BE-GAP B13: no KOT, low-stock or hourly figures on the dashboard endpoint.
        pendingKots: 0,
        lowStockItems: 0,
        hourlySales: [],
      };
    },
    locations: async (signal?: AbortSignal): Promise<LocationDashboard> => {
      const rows = await client.get<Row[]>(p('/dashboard/locations'), { signal });
      const known = new Map((ctx.me?.locations ?? []).map((l) => [l.id, l]));
      const sales = rows.reduce((sum, r) => sum + (r.sales ?? 0), 0);
      const orders = rows.reduce((sum, r) => sum + (r.ordersCount ?? 0), 0);
      return {
        asOf: iso(new Date()),
        totals: {
          salesToday: m(sales),
          ordersToday: orders,
          averageOrderValue: m(orders ? Math.round(sales / orders) : 0),
          lowStockItems: 0,
        },
        locations: rows.map((r) => {
          const loc = known.get(r.locationId);
          return {
            location: {
              id: r.locationId,
              code: loc?.code ?? '',
              name: r.locationName ?? loc?.name ?? '',
              type: loc?.type ?? 'RETAIL',
            },
            salesToday: m(r.sales),
            ordersToday: r.ordersCount ?? 0,
            averageOrderValue: m(r.ordersCount ? Math.round(r.sales / r.ordersCount) : 0),
            openTables: 0,
            pendingKots: 0,
            lowStockItems: 0,
            hourlySales: [],
          };
        }),
      };
    },
  };

  return { reports, dashboard };
}
