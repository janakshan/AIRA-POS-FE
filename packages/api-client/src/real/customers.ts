import type {
  CreateCustomerRequest,
  Customer,
  CustomerDetail,
  CustomerLedgerEntry,
  CustomerListParams,
  CustomerOrderListParams,
  ReceiveCustomerPaymentRequest,
  UpdateCustomerRequest,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import { compact, enc, fetchAllPages, iso, money, p, type Client, type Row } from './http';
import { toOrder } from './mappers/order';

type Page = { items: Row[]; total: number; page: number; pageSize: number };

export function toCustomer(row: Row, currency: string): Customer {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    type: row.type,
    phones: (row.phones ?? []).map((ph: Row) => ({
      number: ph.number,
      ...(ph.label ? { label: ph.label } : {}),
      primary: !!ph.primary,
    })),
    ...(row.address ? { address: row.address } : {}),
    ...(row.deliveryAddress ? { deliveryAddress: row.deliveryAddress } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    outstanding: money(row.outstandingMinor, currency),
    lastOrderAt: row.lastOrderAt ? iso(row.lastOrderAt) : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** The last nine digits match a stored E.164 number whatever format was typed. */
const phoneDigits = (phone: string) => phone.replace(/\D/g, '').slice(-9);

/**
 * BE-GAP: the server matches `search` as a substring of the stored +94… number, so a local
 * `0…` or international `0094…`/`+94…` prefix never matches. Phone-looking searches are sent
 * as their national digits instead; anything else (names) goes through unchanged.
 */
export function customerSearchTerm(search: string | undefined): string | undefined {
  const raw = search?.trim();
  if (!raw || !/^[\d\s+()-]+$/.test(raw)) return raw || undefined;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0094')) digits = digits.slice(4);
  else if (raw.startsWith('+94') || (digits.startsWith('94') && digits.length === 11))
    digits = digits.slice(2);
  digits = digits.replace(/^0+/, '');
  return digits || undefined;
}

const customerBody = (body: CreateCustomerRequest | UpdateCustomerRequest) =>
  compact({
    name: body.name,
    type: body.type,
    address: body.address,
    deliveryAddress: body.deliveryAddress,
    notes: body.notes,
    phones: body.phones ?? (body.phone ? [{ number: body.phone, primary: true }] : undefined),
  });

export function realCustomers(client: Client, ctx: RealContext) {
  const currency = () => ctx.currency;

  const get = async (id: string, signal?: AbortSignal): Promise<CustomerDetail> => {
    const [row, orders] = await Promise.all([
      client.get<Row>(p(`/customers/${enc(id)}`), { signal }),
      // Paid orders give the stats the detail screen shows (the backend has none).
      fetchAllPages(
        (page, pageSize) =>
          client.get<Page>(p(`/customers/${enc(id)}/orders`), {
            query: { page, pageSize },
            signal,
          }),
        5,
      ).catch(() => [] as Row[]),
    ]);
    const customer = toCustomer(row, currency());
    const paid = orders.filter((o) => o.status === 'PAID');
    const spent = paid.reduce((sum, o) => sum + (o.totalAmount ?? 0), 0);
    return {
      ...customer,
      stats: {
        orderCount: paid.length,
        totalSpent: money(spent, currency()),
        averageOrder: money(paid.length ? Math.round(spent / paid.length) : 0, currency()),
        lastOrderAt: customer.lastOrderAt ?? (paid[0] ? iso(paid[0].createdAt) : null),
      },
    };
  };

  const customers: RbpApi['customers'] = {
    list: async (params: CustomerListParams = {}, signal?: AbortSignal) => {
      const search = params.phone ? phoneDigits(params.phone) : customerSearchTerm(params.search);
      const res = await client.get<Page>(p('/customers'), {
        query: compact({
          search: search || undefined,
          type: params.type,
          hasBalance: params.owes ? true : undefined,
          page: params.page,
          pageSize: params.pageSize,
        }),
        signal,
      });
      const items = res.items.map((r) => toCustomer(r, currency()));
      const owing = items.filter((c) => c.outstanding.amount > 0);
      return {
        ...res,
        items,
        // BE-GAP: no tenant-wide totals; this page's are the best available.
        summary: {
          totalOutstanding: money(
            owing.reduce((sum, c) => sum + c.outstanding.amount, 0),
            currency(),
          ),
          owingCount: owing.length,
        },
      };
    },
    get,
    orders: async (id: string, params: CustomerOrderListParams = {}, signal?: AbortSignal) => {
      const res = await client.get<Page>(p(`/customers/${enc(id)}/orders`), {
        query: { page: params.page, pageSize: params.pageSize },
        signal,
      });
      const items = res.items.map(toOrder);
      // BE-GAP B18: status isn't filtered server-side.
      return {
        ...res,
        items: params.status ? items.filter((o) => o.status === params.status) : items,
      };
    },
    // BE-GAP B9: the backend has no running balance (and currently fails on BigInt `seq`).
    ledger: async (id: string, signal?: AbortSignal) => {
      const [customer, rows] = await Promise.all([
        client.get<Row>(p(`/customers/${enc(id)}`), { signal }),
        fetchAllPages((page, pageSize) =>
          client.get<Page>(p(`/customers/${enc(id)}/ledger`), {
            query: { page, pageSize },
            signal,
          }),
        ),
      ]);
      // Newest first: walk back from today's balance.
      let balance: number = customer.outstandingMinor ?? 0;
      const entries: CustomerLedgerEntry[] = rows.map((r) => {
        const entry: CustomerLedgerEntry = {
          id: r.id,
          at: iso(r.at),
          kind: r.kind,
          reference: r.reference,
          orderId: r.orderId ?? null,
          locationId: r.locationId ?? null,
          amount: money(r.amountMinor, currency()),
          balance: money(balance, currency()),
          by: r.by ?? null,
        };
        balance -= r.amountMinor ?? 0;
        return entry;
      });
      return entries.reverse();
    },
    receivePayment: async (id: string, body: ReceiveCustomerPaymentRequest) => {
      const res = await client.post<{ id: string; number: string }>(
        p(`/customers/${enc(id)}/payments`),
        compact({
          amountMinor: body.amount.amount,
          method: body.method,
          reference: body.reference || undefined,
          note: body.note || undefined,
        }),
      );
      const customer = toCustomer(await client.get<Row>(p(`/customers/${enc(id)}`)), currency());
      return {
        customer,
        payment: {
          id: res.id,
          customerId: customer.id,
          number: res.number,
          amount: body.amount,
          method: body.method,
          ...(body.reference ? { reference: body.reference } : {}),
          ...(body.note ? { note: body.note } : {}),
          locationId: ctx.me?.currentLocation?.id ?? null,
          receivedBy: ctx.me?.user.displayName ?? '',
          at: new Date().toISOString(),
        },
      };
    },
    create: async (body: CreateCustomerRequest) =>
      toCustomer(await client.post<Row>(p('/customers'), customerBody(body)), currency()),
    update: async (id: string, body: UpdateCustomerRequest) =>
      toCustomer(
        await client.patch<Row>(p(`/customers/${enc(id)}`), customerBody(body)),
        currency(),
      ),
  };

  return { customers };
}
