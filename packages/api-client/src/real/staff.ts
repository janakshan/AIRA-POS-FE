import type {
  CashShift,
  CashShiftEventRequest,
  CloseCashShiftRequest,
  EmployeeListParams,
  EmployeeRequest,
  EmployeeView,
  OpenCashShiftRequest,
  StaffMeal,
  StaffMealListParams,
  StaffMealRequest,
  StaffMealVoidRequest,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import {
  compact,
  enc,
  fetchAllPages,
  flatVerification,
  iso,
  money,
  p,
  unsupported,
  type Client,
  type Row,
} from './http';

type Page = { items: Row[]; total: number; page: number; pageSize: number };

/** A cash shift as `GET /staff/cash-shifts/:id` answers it (also the sync feed's `cashShift`). */
export function toCashShift(row: Row, currency: string): CashShift {
  const m = (amount: number | null | undefined) => money(amount, currency);
  const float = row.openingFloatMinor ?? 0;
  return {
    id: row.id,
    number: row.number,
    locationId: row.locationId,
    deviceId: row.deviceId,
    deviceName: row.deviceName,
    status: row.status,
    openedBy: { employeeId: row.openedByEmployeeId, name: row.openedByName },
    openedAt: iso(row.openedAt),
    openingFloat: m(float),
    // Every shift answer is the full view since pos_backend 61cf28f: events (oldest first) and
    // the cash figures, live while OPEN, stored once CLOSED (BACKEND_TICKET_CASH_SHIFT).
    events: (row.events ?? []).map((e: Row) => ({
      id: e.id,
      type: e.type,
      amount: m(e.amountMinor),
      note: e.note,
      by: e.byName,
      at: iso(e.at),
      ...(e.approvedByName ? { approvedBy: e.approvedByName } : {}),
    })),
    cashSales: m(row.cashSalesMinor ?? 0),
    cashRefunds: m(row.cashRefundsMinor ?? 0),
    expectedCash: m(row.expectedCashMinor ?? float),
    ...(row.closedByEmployeeId
      ? { closedBy: { employeeId: row.closedByEmployeeId, name: row.closedByName ?? '' } }
      : {}),
    ...(row.closedAt ? { closedAt: iso(row.closedAt) } : {}),
    ...(row.countedCashMinor != null ? { countedCash: m(row.countedCashMinor) } : {}),
    ...(row.varianceMinor != null ? { variance: m(row.varianceMinor) } : {}),
    ...(row.note ? { note: row.note } : {}),
  };
}

export function realStaff(client: Client, ctx: RealContext) {
  const m = (amount: number | null | undefined) => money(amount, ctx.currency);

  const toEmployee = (row: Row): EmployeeView => ({
    id: row.id,
    tenantId: row.tenantId,
    code: row.code,
    fullName: row.fullName,
    jobTitle: row.jobTitle,
    locationIds: (row.locations ?? []).map((l: Row) => l.locationId),
    isActive: row.isActive,
    ...(row.phone ? { phone: row.phone } : {}),
    monthlyFoodAllowance: m(row.monthlyFoodAllowanceMinor),
    ...(row.joinedAt ? { joinedAt: iso(row.joinedAt).slice(0, 10) } : {}),
    // BE-GAP B13: no attendance, meal totals or login link on the backend's employee.
    clockedIn: null,
    locations: (row.locations ?? []).map((l: Row) => ({
      id: l.locationId,
      name: l.location?.name ?? '',
    })),
    mealsThisMonth: m(0),
    login: null,
    // OFFLINE-14: whether an offline till can check this PIN.
    ...(typeof row.offlinePinReady === 'boolean' ? { offlinePinReady: row.offlinePinReady } : {}),
  });

  const toShift = (row: Row): CashShift => toCashShift(row, ctx.currency);

  const toMeal = (row: Row): StaffMeal => ({
    id: row.id,
    number: row.number,
    employeeId: row.employeeId,
    employeeName: row.employeeName ?? row.employee?.fullName ?? '',
    locationId: row.locationId,
    lines: (row.lines ?? []).map((l: Row) => ({
      productId: l.productId,
      code: l.code,
      name: l.name,
      unit: l.unit ?? 'pcs',
      quantity: l.quantity,
      unitPrice: m(l.unitPriceMinor),
      lineValue: m(l.lineValueMinor),
    })),
    value: m(row.valueMinor),
    source: row.source ?? 'HR',
    approvedBy: row.approvedByName ?? '',
    reason: {
      code: row.reasonCode,
      label: row.reasonLabel ?? row.reasonCode,
      ...(row.reasonComment ? { comment: row.reasonComment } : {}),
    },
    recordedBy: row.recordedByName ?? '',
    at: iso(row.at),
    status: row.status,
    ...(row.voidedAt
      ? {
          voided: {
            at: iso(row.voidedAt),
            by: row.voidedByName ?? '',
            approvedBy: row.voidApprovedByName ?? '',
            reason: {
              code: row.voidReasonCode ?? '',
              label: row.voidReasonLabel ?? row.voidReasonCode ?? '',
              ...(row.voidReasonComment ? { comment: row.voidReasonComment } : {}),
            },
          },
        }
      : {}),
  });

  /** The backend takes a verification id where the frontend sends the employee's PIN. */
  const verifyPin = async (pin: string, action: 'pos.shift.open' | 'pos.shift.close') =>
    (await client.post<{ verificationId: string }>(p('/employee-verifications'), { pin, action }))
      .verificationId;

  const employeeBody = (body: EmployeeRequest) =>
    compact({
      fullName: body.fullName,
      jobTitle: body.jobTitle,
      phone: body.phone || undefined,
      locationIds: body.locationIds,
      pin: body.pin || undefined,
      monthlyFoodAllowanceMinor: body.monthlyFoodAllowance,
    });

  const monthRange = (month?: string) => {
    const [y, mo] = (month ?? new Date().toISOString().slice(0, 7)).split('-').map(Number);
    const from = new Date(Date.UTC(y ?? 1970, (mo ?? 1) - 1, 1));
    const to = new Date(Date.UTC(y ?? 1970, mo ?? 1, 1) - 1);
    return { from: from.toISOString(), to: to.toISOString() };
  };

  const staff: RbpApi['staff'] = {
    employees: {
      list: async (params: EmployeeListParams = {}, signal?: AbortSignal) => {
        const rows = await fetchAllPages((page, pageSize) =>
          client.get<Page>(p('/staff/employees'), {
            query: compact({
              search: params.search || undefined,
              locationId: params.locationId,
              isActive: params.active,
              page,
              pageSize,
            }),
            signal,
          }),
        );
        // BE-GAP B18: filters may be ignored server-side; apply them here too.
        const search = params.search?.toLowerCase();
        return rows.map(toEmployee).filter((e) => {
          if (params.active !== undefined && e.isActive !== params.active) return false;
          if (params.locationId && !e.locationIds.includes(params.locationId as never))
            return false;
          if (search && !`${e.fullName} ${e.code} ${e.jobTitle}`.toLowerCase().includes(search))
            return false;
          return true;
        });
      },
      get: async (id: string, signal?: AbortSignal) =>
        toEmployee(await client.get<Row>(p(`/staff/employees/${enc(id)}`), { signal })),
      create: async (body: EmployeeRequest) =>
        toEmployee(await client.post<Row>(p('/staff/employees'), employeeBody(body))),
      update: async (id: string, body: EmployeeRequest) => {
        // BE-GAP: the update DTO has no isActive.
        const existing = await client.get<Row>(p(`/staff/employees/${enc(id)}`));
        if (body.isActive !== undefined && body.isActive !== existing.isActive) {
          unsupported('Deactivating an employee');
        }
        return toEmployee(
          await client.put<Row>(p(`/staff/employees/${enc(id)}`), employeeBody(body)),
        );
      },
    },
    attendance: {
      day: async () => unsupported('Attendance'),
      history: async () => unsupported('Attendance'),
      clock: async () => unsupported('Attendance'),
    },
    roster: {
      get: async () => unsupported('The roster'),
      assign: async () => unsupported('The roster'),
    },
    cashShifts: {
      list: async (locationId?: string, signal?: AbortSignal) => {
        const rows = await fetchAllPages(
          (page, pageSize) =>
            client.get<Page>(p('/staff/cash-shifts'), {
              query: compact({ locationId, page, pageSize }),
              signal,
            }),
          3,
        );
        return rows.filter((r) => !locationId || r.locationId === locationId).map(toShift);
      },
      current: async (signal?: AbortSignal) => {
        const row = await client.get<Row | null>(p('/staff/cash-shifts/current'), { signal });
        return row && row.id ? toShift(row) : null;
      },
      open: async (body: OpenCashShiftRequest) => {
        const verificationId = await verifyPin(body.pin, 'pos.shift.open');
        return toShift(
          await client.post<Row>(p('/staff/cash-shifts'), {
            openingFloatMinor: body.openingFloat,
            verificationId,
          }),
        );
      },
      // Answers the whole shift, expected cash included. A cash out above the drawer is 400
      // CASH_OUT_EXCEEDS_DRAWER (details.expectedCash, fieldErrors.amount).
      event: async (id: string, body: CashShiftEventRequest) =>
        toShift(
          await client.post<Row>(p(`/staff/cash-shifts/${enc(id)}/events`), {
            type: body.type,
            amountMinor: body.amount,
            note: body.note,
          }),
        ),
      close: async (id: string, body: CloseCashShiftRequest) => {
        const verificationId = await verifyPin(body.pin, 'pos.shift.close');
        return toShift(
          await client.post<Row>(
            p(`/staff/cash-shifts/${enc(id)}/close`),
            compact({ countedCashMinor: body.countedCash, verificationId, note: body.note }),
          ),
        );
      },
    },
    meals: {
      list: async (params: StaffMealListParams = {}, signal?: AbortSignal) => {
        const { from, to } = monthRange(params.month);
        const rows = await fetchAllPages(
          (page, pageSize) =>
            client.get<Page>(p('/staff/meals'), {
              query: compact({
                employeeId: params.employeeId,
                locationId: params.locationId,
                from,
                to,
                page,
                pageSize,
              }),
              signal,
            }),
          5,
        );
        // BE-GAP B18: filters may be ignored server-side.
        return rows.map(toMeal).filter((meal) => {
          if (params.employeeId && meal.employeeId !== params.employeeId) return false;
          if (params.locationId && meal.locationId !== params.locationId) return false;
          return meal.at >= from && meal.at <= to;
        });
      },
      create: async (body: StaffMealRequest) =>
        toMeal(
          await client.post<Row>(p('/staff/meals'), {
            employeeId: body.employeeId,
            lines: body.lines,
            ...flatVerification(body.verification),
          }),
        ),
      void: async (id: string, body: StaffMealVoidRequest) =>
        toMeal(
          await client.post<Row>(
            p(`/staff/meals/${enc(id)}/void`),
            flatVerification(body.verification),
          ),
        ),
    },
    allowance: async () => unsupported('The food allowance report'),
  };

  return { staff };
}
