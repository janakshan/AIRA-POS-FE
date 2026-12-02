import type { StaffMeal } from '@rbp/types';
import { newId, nowIso } from '@rbp/utils';
import type { VerifiedAction } from './audit';
import type { MockContext } from './context';
import { db } from './db';
import { MockHttpError } from './http';
import { nextInventoryNumber } from './inventory';

/**
 * A-398: food taken back from the kitchen and eaten by staff is a real staff meal (source POS),
 * as on the server: for `employeeId`, else the employee who approved. Valued at the location's
 * price. The caller posts its one STAFF_MEAL movement, referencing the meal returned here.
 */
export function recordKitchenStaffMeal(
  ctx: MockContext,
  input: {
    locationId: string;
    productId: string;
    quantity: number;
    employeeId?: string;
    verified?: VerifiedAction;
  },
): Pick<StaffMeal, 'id' | 'number'> | null {
  const state = db.get();
  const tenantId = ctx.me.tenant.id;
  const eaterId = input.employeeId ?? input.verified?.employee.id;
  if (!eaterId) return null;
  const employee = state.employees.find((e) => e.id === eaterId && e.tenantId === tenantId);
  if (!employee) {
    throw new MockHttpError('VALIDATION_FAILED', 400, 'Employee not found', {
      fieldErrors: { staffMealEmployeeId: 'validation.employeeRequired' },
    });
  }
  const product = state.products.find((p) => p.id === input.productId && p.tenantId === tenantId);
  if (!product) return null;
  const row = state.locationProducts.find(
    (r) => r.locationId === input.locationId && r.productId === product.id,
  );
  const unitPrice = row?.priceOverride ?? product.basePrice;
  const value = { amount: unitPrice.amount * input.quantity, currency: unitPrice.currency };
  const meal: StaffMeal & { tenantId: string } = {
    id: newId('sml'),
    tenantId,
    number: nextInventoryNumber(ctx, 'SML'),
    employeeId: employee.id,
    employeeName: employee.fullName,
    locationId: input.locationId as StaffMeal['locationId'],
    lines: [
      {
        productId: product.id,
        code: product.code,
        name: product.name,
        unit: product.stockUnit ?? 'pcs',
        quantity: input.quantity,
        unitPrice,
        lineValue: value,
      },
    ],
    value,
    source: 'POS',
    approvedBy: input.verified?.employee.fullName ?? ctx.me.user.displayName,
    reason: input.verified?.reason ?? { code: 'STAFF_MEAL', label: 'Staff meal' },
    recordedBy: ctx.me.user.displayName,
    at: nowIso(),
    status: 'RECORDED',
  };
  db.update((d) => {
    d.staffMeals.push(meal);
  });
  return { id: meal.id, number: meal.number };
}
