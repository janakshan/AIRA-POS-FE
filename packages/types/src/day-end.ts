import type { SensitiveActionContext } from './audit';
import type { IsoDateTime, LocationId, Money } from './common';
import type { PaymentMethod } from './order';
import type { CashShiftStatus } from './staff';

/**
 * POS-013 X report and POS-014 location day-end (Z report), BACKEND_TICKET_OFFLINE_06,
 * docs/OFFLINE_MASTER_PLAN.md §4.4 / §9.2 (A-421, A-422). Amounts are Money (minor units).
 */

/** The figures an X report and a day-end share (one till's shift, or a location's day). */
export interface TillFigures {
  sales: {
    /** Sales made (paid orders, voided ones included: they were sales until voided). */
    count: number;
    /** Before discounts. */
    gross: Money;
    discounts: Money;
    serviceCharge: Money;
    /** Other charges (delivery, packaging…). */
    charges: Money;
    tax: Money;
    /** What the sales came to (order totals). */
    net: Money;
  };
  /** Sale payments by method. */
  byMethod: { method: PaymentMethod; count: number; amount: Money }[];
  refunds: { count: number; amount: Money; byMethod: { method: PaymentMethod; amount: Money }[] };
  voids: { count: number; amount: Money };
  cancelled: { count: number };
  /** Money received against customer accounts (CUS-005). */
  customerPayments: { count: number; amount: Money; byMethod: { method: string; amount: Money }[] };
  /** The cash drawer(s): float + cash sales − cash refunds + cash in − cash out + cash on account. */
  cash: {
    openingFloat: Money;
    cashSales: Money;
    cashRefunds: Money;
    cashIn: Money;
    cashOut: Money;
    cashOnAccount: Money;
    expected: Money;
  };
}

/** `GET /reports/x`: one of the two; neither = this device's open shift. */
export interface XReportParams {
  shiftId?: string;
  deviceId?: string;
}

/** POS-013: a till's shift so far (or at its close). */
export interface XReport extends TillFigures {
  generatedAt: IsoDateTime;
  shift: {
    id: string;
    number: string;
    deviceId: string;
    deviceName: string;
    /** The till's receipt series code (offline plan §6); null until the device has one. */
    tillCode: string | null;
    status: CashShiftStatus;
    openedAt: IsoDateTime;
    openedBy: string;
    closedAt: IsoDateTime | null;
  };
  /** Orders still open or held on this till. */
  openOrders: { count: number; amount: Money };
}

export type DayEndStatus = 'PENDING' | 'CLOSED' | 'FORCED';

/** A till with sales still waiting to upload (OFFLINE-12 heartbeat). */
export interface DayEndPendingDevice {
  deviceId: string;
  name: string;
  tillCode: string | null;
  pendingRecords: number;
  oldestPendingAt: IsoDateTime | null;
  lastSeenAt: IsoDateTime | null;
}

export interface DayEndShift {
  id: string;
  number: string;
  deviceName: string;
  status: CashShiftStatus;
  expected: Money;
  counted: Money | null;
  variance: Money | null;
}

/** POS-014 the location's day, closed (or waiting for tills to upload). */
export interface DayEnd {
  id: string;
  locationId: LocationId;
  /** YYYY-MM-DD, the location's local date. */
  businessDate: string;
  status: DayEndStatus;
  requestedAt: IsoDateTime;
  requestedBy: string;
  closedAt: IsoDateTime | null;
  /** Set when the day was closed with tills still waiting to upload. */
  forced: { reasonCode: string; reasonLabel?: string; comment?: string; approvedBy: string } | null;
  totals: TillFigures;
  shifts: DayEndShift[];
  /** Till closes made offline and how they differ from the uploaded figures (D7). */
  provisional: {
    shiftId: string;
    /** What the till printed at its offline close; a figure it didn't send is missing. */
    tillTotals: ProvisionalFigures;
    /** Final − till, per figure the till sent (OFFLINE-17 X1). */
    difference: ProvisionalFigures;
  }[];
  pendingDevices: DayEndPendingDevice[];
  /** Records uploaded after the day was closed (issue SHIFT_CLOSED); the totals stay as closed. */
  lateRecords: number;
}

/** A shift's figures as the till worked them out offline, against the server's final ones. */
export interface ProvisionalFigures {
  net?: Money;
  expectedCash?: Money;
  cashSales?: Money;
  cashRefunds?: Money;
}

export interface DayEndParams {
  locationId: string;
  /** YYYY-MM-DD; default today at the location. */
  businessDate?: string;
}

/** A till of the location on the day-end screen. */
export interface DayEndTill {
  deviceId: string;
  name: string;
  tillCode: string | null;
  /** The day's shifts on this till, newest first. */
  shifts: { id: string; number: string; status: CashShiftStatus; openedBy: string }[];
  /** Sales recorded on the till and not uploaded yet (0 when online). */
  pendingRecords: number;
  oldestPendingAt: IsoDateTime | null;
  lastSeenAt: IsoDateTime | null;
}

/** `GET /reports/day-end/preview`: what closing the day would close. */
export interface DayEndPreview {
  locationId: LocationId;
  businessDate: string;
  generatedAt: IsoDateTime;
  tills: DayEndTill[];
  shifts: DayEndShift[];
  totals: TillFigures;
  /** The day-end already asked for (pending, closed or forced), if any. */
  dayEnd: DayEnd | null;
}

/**
 * `POST /reports/day-end`. A PIN for `pos.dayEnd.close`, or with `force` for `pos.dayEnd.force`
 * (its reason is the force reason). Answers 409 `SHIFTS_OPEN` (details.shifts) while a shift is
 * open, 409 `SALES_PENDING_SYNC` (details.devices) while a till waits to upload and not forced.
 */
export interface CloseDayRequest {
  locationId: string;
  businessDate: string;
  verification: SensitiveActionContext;
  force?: boolean;
}
