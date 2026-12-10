import type { AuditEvent, SensitiveActionContext } from './audit';
import type { NameTranslations, TaxMode } from './catalog';
import type { IsoDateTime, LocationId, Money } from './common';
import type { SaleAdjustment } from './pos';

/** Totals as the server computed them (same shape as `computeTotals`). */
export interface OrderTotals {
  subtotal: Money;
  lineDiscounts: Money;
  billDiscounts: { id: string; label: string; amount: Money }[];
  discountTotal: Money;
  serviceCharge: Money;
  serviceChargeBps: number;
  serviceOverridden: boolean;
  charges: { id: string; code: string; label: string; amount: Money }[];
  tax: Money;
  total: Money;
  /**
   * The server's running figures (OVERPAYMENT ticket, pos_backend 63c3ce3): kept up to date after
   * every payment, void, return and line change; `amountDue` is 0 once PAID / VOIDED / CANCELLED.
   * Absent from servers before it (and the mock): the till works them out from the payments.
   */
  amountPaid?: Money;
  amountDue?: Money;
  /** Change handed back across the bill's cash payments. */
  changeAmount?: Money;
  itemCount: number;
  lines: {
    productId: string | undefined;
    /** A-407: the line's own service type, when it has one. */
    serviceType?: ServiceType;
    unitPrice: Money;
    gross: Money;
    discount: Money;
    net: Money;
    /**
     * After the line's own item discounts only, before its share of bill discounts (the till
     * shows this on the line; the bill discount shows once, in the totals). Local maths only.
     */
    itemNet?: Money;
  }[];
}

export type OrderStatus = 'OPEN' | 'HELD' | 'PAID' | 'CANCELLED' | 'VOIDED';
/** REST-002/005/006 order types (RETAIL = counter sale). */
export type OrderType = 'RETAIL' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
/**
 * A-407: a line's own service type on a DINE_IN order. TAKEAWAY = a parcel item (takeaway price,
 * no service charge, packing charge, PARCEL on the KOT). Absent = the order's type.
 */
export type ServiceType = 'DINE_IN' | 'TAKEAWAY';
/** REQ-495…518 delivery lifecycle. */
export type DeliveryStatus =
  'NEW' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface OrderDelivery {
  address: string;
  phone: string;
  instructions?: string;
  status: DeliveryStatus;
  /** DEL-003 rider (an employee who can deliver). */
  riderId?: string;
  riderName?: string;
  assignedAt?: IsoDateTime;
  /** DEL-002 timeline: every status change, oldest first. */
  history?: { status: DeliveryStatus; at: IsoDateTime; by: string }[];
}
export type PaymentMethod = 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT';

export interface OrderLine {
  id: string;
  /** null for an open item (A-418, BACKEND_TICKET_OFFLINE_05). */
  productId: string | null;
  /** A-418: name and price typed at the till; no product, no stock. */
  openItem?: true;
  /** An open item's kitchen station (A-418); absent = no kitchen ticket. Products use their own. */
  stationId?: string;
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  /** Currently on the order (after cancellations). */
  quantity: number;
  /** Cancelled on the saved order with PIN + reason (never deleted). */
  cancelledQuantity: number;
  /** Returned after payment (POS-011). */
  returnedQuantity: number;
  /** Already sent to the kitchen (KOT); later additions go in a new KOT. */
  sentQuantity: number;
  /** Special instructions for the kitchen, e.g. "No onion" (REQ-340…352). */
  note?: string;
  /** Location price at the time of sale (before POS price changes/discounts). */
  unitPrice: Money;
  taxMode: TaxMode;
  serviceCharge: boolean;
  /** A-407: TAKEAWAY = parcel item on a dine-in order. Absent = the order's type. */
  serviceType?: ServiceType;
}

export interface Payment {
  id: string;
  method: PaymentMethod;
  amount: Money;
  /** Cash handed over (CASH only). */
  tendered?: Money;
  change?: Money;
  /** Card auth code / bank transfer reference. */
  reference?: string;
  status: 'CAPTURED' | 'REFUNDED';
  /** When the money changed hands (offline: the till's time, plan §10.2). Absent = `createdAt`. */
  occurredAt?: IsoDateTime;
  /** The cash shift it belongs to (shift totals use it, plan §9). */
  shiftId?: string | null;
  /** Refund records point at what they refund (returns, voids). */
  kind: 'SALE' | 'REFUND';
  createdAt: IsoDateTime;
  createdBy: string;
}

export interface OrderApproval {
  reason: NonNullable<AuditEvent['reason']>;
  approvedBy: { id: string; fullName: string };
  at: IsoDateTime;
}

export interface OrderReturn {
  id: string;
  number: string;
  lines: {
    lineId: string;
    productId: string | null;
    name: string;
    quantity: number;
    amount: Money;
  }[];
  amount: Money;
  refundMethod: PaymentMethod;
  approval: OrderApproval;
  createdAt: IsoDateTime;
  createdBy: string;
}

/** A saved sale (Hold/Pay onward). Drafts live on the device until then. */
export interface Order {
  id: string;
  number: string;
  /**
   * The server's edit counter (`GET /orders/:id`, the sync feed). An offline till sends the one
   * it saw as `baseVersion` when it changes the bill, so the server can tell "changed here only"
   * from "changed on both" (FRONTEND_TICKET_OFFLINE_21 #6). Absent where the server's list omits it.
   */
  version?: number;
  type: OrderType;
  status: OrderStatus;
  /** Dine-in table (REST-001). */
  table: { id: string; name: string } | null;
  delivery: OrderDelivery | null;
  /** Bill printed for the table (REST-007). */
  billPrintedAt?: IsoDateTime;
  locationId: LocationId;
  deviceId: string | null;
  /** Device that has it open (resumed); prevents two terminals editing one order. */
  openedByDeviceId: string | null;
  customer: { id: string; name: string; phone: string | null } | null;
  lines: OrderLine[];
  /** Approved discounts/charges/price changes attached to this order. */
  adjustments: SaleAdjustment[];
  totals: OrderTotals;
  payments: Payment[];
  returns: OrderReturn[];
  holdLabel?: string;
  createdBy: string;
  createdAt: IsoDateTime;
  heldAt?: IsoDateTime;
  paidAt?: IsoDateTime;
  /** Cancel (unpaid) or void (paid) — who approved and why. */
  cancellation?: OrderApproval;
  /** A-419: this bill was merged into another one (it is CANCELLED, its items live there). */
  mergedIntoOrderId?: string;
  /** A-419: this bill was split off another one. */
  splitFromOrderId?: string;
}

export interface OrderListParams {
  status?: OrderStatus;
  /** Order number or customer name/phone. */
  search?: string;
  /** ISO; e.g. start of today. */
  from?: string;
  /** ISO, inclusive (SAL-001). */
  to?: string;
  page?: number;
  pageSize?: number;
  type?: OrderType;
  /** Orders with a sale payment by this method (SAL-001). */
  paymentMethod?: PaymentMethod;
  deliveryStatus?: DeliveryStatus;
}

/** A-418: an open item's own fields (BACKEND_TICKET_OFFLINE_05). */
export interface OpenItemInput {
  /** 1–60 characters, printed as typed. */
  name: string;
  /** Minor units, > 0. */
  unitPrice: number;
  /** Default: the location's default tax mode. */
  taxMode?: TaxMode;
  /** Default false. */
  serviceCharge?: boolean;
  /** Kitchen station for the KOT; default none. */
  stationId?: string;
}

/** A line has either `productId` (a catalogue item) or `openItem` (A-418), never both. */
export interface OrderLineInput {
  productId?: string;
  /** A-418: name and price typed at the till; needs `pos.openItem`. */
  openItem?: OpenItemInput;
  /** The till's own line id (OFFLINE-01); an open item keeps it on the saved order. */
  id?: string;
  quantity: number;
  note?: string;
  /** A-407: DINE_IN orders only. A product can be on the order once per service type. */
  serviceType?: ServiceType;
}

export interface OrderTypeInput {
  type?: OrderType;
  tableId?: string | null;
  delivery?: { address: string; phone: string; instructions?: string } | null;
}

export interface CreateOrderRequest extends OrderTypeInput {
  /**
   * OFFLINE-01: the order id made by an offline till (`ord_` + ULID), so a sale it finishes
   * offline after this call hung is the same order on the server. Set by the offline layer only.
   */
  id?: string;
  lines: OrderLineInput[];
  customerId?: string | null;
  adjustmentIds: string[];
  status: 'OPEN' | 'HELD';
  holdLabel?: string;
}

/** Sync a resumed order back (Hold again / before Pay). Reductions must already be cancelled. */
export interface UpdateOrderLinesRequest extends OrderTypeInput {
  lines: OrderLineInput[];
  customerId?: string | null;
  adjustmentIds: string[];
  status?: 'OPEN' | 'HELD';
  holdLabel?: string;
}

export interface PayOrderRequest {
  /** OFFLINE-01: the payment id made by an offline till (`pay_` + ULID); see CreateOrderRequest.id. */
  id?: string;
  method: PaymentMethod;
  /**
   * A-417 split payment: the part of the bill this tender covers. Absent = what is still owed
   * (cash: at most what was handed over). Less than what's owed leaves the order OPEN.
   */
  amount?: Money;
  /** CASH: cash handed over. */
  tendered?: Money;
  /** BANK_TRANSFER reference (CARD gets a simulated auth code). */
  reference?: string;
}

/** What happens to food that was already sent to the kitchen (SCN-004, REQ-423…459). */
export type PreparedDisposition = 'NOT_PREPARED' | 'RESALE' | 'WASTAGE' | 'STAFF_MEAL';

export interface CancelItemRequest {
  /** How many to take off the saved line. */
  quantity: number;
  verification: SensitiveActionContext;
  /** Required when the cancelled units were already sent to the kitchen. */
  disposition?: PreparedDisposition;
  /** STAFF_MEAL: who ate it (recorded as their staff meal); default the approving employee. */
  staffMealEmployeeId?: string;
}

export interface OrderApprovalRequest {
  verification: SensitiveActionContext;
}

/**
 * POS-012 cancel: like cancelling items, food the kitchen already has needs a disposition.
 * An empty order (every item already removed with its own approval, nothing paid) is cancelled
 * without one (A-384); any other order needs the verification.
 */
export interface CancelOrderRequest {
  verification?: SensitiveActionContext;
  disposition?: PreparedDisposition;
  /** STAFF_MEAL: who ate it (recorded as their staff meal); default the approving employee. */
  staffMealEmployeeId?: string;
}

export interface CreateReturnRequest {
  lines: { lineId: string; quantity: number }[];
  /** ORIGINAL = back to how it was paid (credit sale → reduces the customer balance). */
  refundMethod: 'CASH' | 'ORIGINAL';
  /** Returned goods go back into stock (default). false = recorded as wastage. */
  restock?: boolean;
  verification: SensitiveActionContext;
}

/** POS-009 receipt view model — everything the printer or preview needs, already resolved. */
export interface Receipt {
  /** BILL = pro-forma bill for the table before payment (REST-007). */
  copy: 'ORIGINAL' | 'REPRINT' | 'BILL';
  orderType: OrderType;
  table: string | null;
  kind: 'SALE' | 'RETURN';
  business: {
    name: string;
    logoText: string;
    /** Business type under the name, e.g. "Restaurant and Bakery" (A-319). */
    tagline?: string;
    phone?: string;
    taxRegNo?: string;
  };
  /** `address` may hold several lines, printed one under another. */
  location: {
    name: string;
    address: string;
    /** Print the location name under the business name (business setting, A-319). */
    showName?: boolean;
  };
  number: string;
  /** For a return receipt: the sale it refers to. */
  originalNumber?: string;
  at: IsoDateTime;
  cashier: string;
  device: string | null;
  customer: { name: string; phone: string | null } | null;
  lines: {
    name: string;
    quantity: number;
    unitPrice: Money;
    total: Money;
    note?: string;
    /** A-407: a takeaway item on a dine-in bill (printed under "Parcel"). */
    parcel?: boolean;
  }[];
  /**
   * `label` is the resolved English text (fallback); `code` (+ `rateBps`) lets the client print
   * fixed rows in the cashier's language. Discounts and other charges carry their own label.
   */
  rows: {
    label: string;
    amount: Money;
    kind: 'default' | 'discount' | 'charge';
    code?: 'SUBTOTAL' | 'ITEM_DISCOUNTS' | 'SERVICE' | 'TAX';
    rateBps?: number;
  }[];
  total: Money;
  /** `method` (+ `tendered` / `refund`) lets the client translate the label. */
  payments: {
    label: string;
    amount: Money;
    reference?: string;
    method?: PaymentMethod;
    tendered?: boolean;
    refund?: boolean;
  }[];
  change?: Money;
  /**
   * A voided sale: what was given back, per method ("VOIDED — Rs 1,200.00 cash returned").
   * Credit isn't handed back: it comes off the customer's account. BACKEND_TICKET_VOID.
   */
  returned?: { method: PaymentMethod; amount: Money }[];
  status: OrderStatus;
  footer: string;
}

/** REST-001 table with its live state (derived from open orders). */
export interface RestaurantTable {
  id: string;
  locationId: LocationId;
  name: string;
  area: string;
  seats: number;
  /** FREE = no bills; BILLING = every bill printed; OCCUPIED otherwise. */
  status: 'FREE' | 'OCCUPIED' | 'BILLING';
  /** Open/held bills on the table, oldest first (several when the table is shared). */
  orders: TableOrder[];
}

export interface TableOrder {
  id: string;
  number: string;
  customerName: string | null;
  total: Money;
  itemCount: number;
  openedAt: IsoDateTime;
  createdBy: string;
  /** Items waiting to be sent to the kitchen. */
  unsent: number;
  billPrinted: boolean;
}

/** REST-001 table set-up (`restaurant.table.manage`). Tables are never deleted. */
export interface SaveTableRequest {
  name: string;
  area: string;
  seats: number;
}

export interface TransferTableRequest {
  toTableId: string;
  /** Which bill to move when the table has several. */
  orderId?: string;
  verification: SensitiveActionContext;
}

/**
 * A-419 (BACKEND_TICKET_OFFLINE_04): `POST /orders/{id}/merge`. `{id}` is the bill that stays;
 * each source's items join it and the source is closed (CANCELLED, `mergedIntoOrderId`), its
 * table freed. Bills with payments can't be merged (409 MERGE_HAS_PAYMENTS).
 */
export interface MergeOrdersRequest {
  sourceOrderIds: string[];
  /** Optimistic check per order id (OFFLINE-01); a mismatch is 409 VERSION_CONFLICT. */
  expectedVersions?: Record<string, number>;
  /** Manager PIN + reason (`restaurant.table.merge`, FRONTEND_TICKET_OFFLINE_03). */
  verification?: SensitiveActionContext;
}

export interface MergeOrdersResponse {
  /** The bill that stays, with every item. */
  order: Order;
  merged: { id: string; number: string; status: 'CANCELLED'; mergedIntoOrderId: string }[];
  /** Bill-wide discounts / charges of the sources: removed (reason MERGED). */
  voidedAdjustments?: { id: string; label: string }[];
}

/**
 * A-419: `POST /orders/{id}/split` moves the chosen quantities to a new bill with its own number,
 * paid separately. Bills with payments can't be split (409 SPLIT_HAS_PAYMENTS); the source must
 * keep at least one item (422 SPLIT_TAKES_EVERYTHING).
 */
export interface SplitOrderRequest {
  /** Client id for the new bill (OFFLINE-01). */
  newOrderId?: string;
  lines: { lineId: string; quantity: number; newLineId?: string }[];
  /** Default the source's table; null for no table. */
  tableId?: string | null;
}

export interface SplitOrderResponse {
  source: Order;
  created: Order;
}

/** KOT-003: the kitchen corrects what happened to the food on a CANCEL ticket. */
export interface KotItemDispositionRequest {
  disposition: PreparedDisposition;
  /** STAFF_MEAL: who ate it; default whoever approved the cancel. */
  staffMealEmployeeId?: string;
}

export type KotStatus = 'NEW' | 'PREPARING' | 'READY' | 'COMPLETED';

/** KOT-001…004 kitchen order ticket: one per kitchen station per round. */
export interface Kot {
  id: string;
  number: string;
  /** SEND = new items; CANCEL = stop/cancel items already sent. */
  kind: 'SEND' | 'CANCEL';
  orderId: string;
  orderNumber: string;
  orderType: OrderType;
  table: string | null;
  locationId: LocationId;
  stationId: string | null;
  stationName: string;
  status: KotStatus;
  items: {
    /** The ticket item's own id: needed to correct its disposition. */
    id?: string;
    lineId: string;
    /** null for an open item (A-418). */
    productId: string | null;
    name: string;
    quantity: number;
    note?: string;
    disposition?: PreparedDisposition;
    /** A-407: a takeaway item on a dine-in order, to be packed (PARCEL band). */
    parcel?: boolean;
  }[];
  createdBy: string;
  createdAt: IsoDateTime;
  startedAt?: IsoDateTime;
  readyAt?: IsoDateTime;
  completedAt?: IsoDateTime;
  /**
   * A-408: how often the ticket has been printed, on any till. A print after the first says COPY
   * (the kitchen already has it). Absent on servers that don't record prints yet.
   */
  printCount?: number;
  /** A-408: the first print. */
  printedAt?: IsoDateTime;
}

/** A-408: a recorded KOT print. `copy`: printed before, so the paper must say COPY. */
export interface KotPrintResponse {
  kot: Kot;
  copy: boolean;
}

export interface KotListParams {
  status?: KotStatus;
  /** Include completed tickets (default: only active). */
  includeCompleted?: boolean;
  stationId?: string;
  /** Only one sale's tickets (A-403). */
  orderId?: string;
}

export interface SendToKitchenResponse {
  order: Order;
  kots: Kot[];
  /** A-404: units taken from the prepared queue instead of the kitchen ("1 × Egg Kottu from prepared"). */
  fromPrepared?: PreparedTaken[];
}

/** Prepared units a sale used instead of sending them to the kitchen (A-404). */
export interface PreparedTaken {
  preparedItemId: string;
  productId: string;
  productName: string;
  lineId: string;
  quantity: number;
}

export interface DeliveryStatusRequest {
  status: DeliveryStatus;
  /** DEL-004 collect on delivery (the order must be paid to be Delivered). */
  payment?: { method: 'CASH' | 'CARD'; tendered?: Money };
}

/** DEL-003 */
export interface DeliveryAssignRequest {
  riderId: string;
}

/** An employee who can deliver, with what they're carrying now. */
export interface DeliveryRider {
  id: string;
  code: string;
  fullName: string;
  phone: string | null;
  /** Assigned and not yet delivered. */
  active: number;
  outNow: number;
}

export interface DeliveryListParams {
  /** YYYY-MM-DD (local); default today. */
  date?: string;
  status?: DeliveryStatus;
  riderId?: string;
}
