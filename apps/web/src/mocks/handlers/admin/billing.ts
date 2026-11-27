import type {
  AdminBillingSummary,
  AdminInvoice,
  AdminInvoiceStatus,
  AdminPaymentInput,
  AdminPlan,
  AdminPlanInput,
  AdminSubscription,
  AdminSubscriptionInput,
  FeatureCode,
  Tenant,
} from '@rbp/types';
import { newId } from '@rbp/utils';
import {
  adminPaymentSchema,
  adminPlanSchema,
  adminSubscriptionSchema,
  adminVoidInvoiceSchema,
} from '@rbp/validation';
import { http } from 'msw';
import { db, type MockDb } from '../../db';
import { API, handle, MockHttpError, parseBody } from '../../http';
import { fieldConflict } from '../settings';
import { type AdminActor, audit, json, requireAdmin, tenantOr404, usage } from './shared';

/**
 * ADM-008/009 plans, subscriptions and invoices. Invoice status is derived from its dates;
 * overdue past the grace days suspends the business when the subscription says so. The mock
 * checks that whenever billing is read; the backend would run it as a daily job.
 */

const DAY = 86_400_000;
const BILLING: AdminActor = { id: 'billing', name: 'Billing', email: '', role: 'SUPER_ADMIN' };

type StoredInvoice = MockDb['invoices'][number];

export function invoiceStatus(inv: StoredInvoice, now = Date.now()): AdminInvoiceStatus {
  if (inv.voidReason) return 'VOID';
  if (inv.paidAt) return 'PAID';
  return Date.parse(inv.dueAt) < now ? 'OVERDUE' : 'DUE';
}

function invoiceView(state: MockDb, inv: StoredInvoice): AdminInvoice {
  const t = state.tenants.find((x) => x.id === inv.tenantId);
  return {
    ...inv,
    tenantCode: t?.code ?? '',
    tenantName: t?.name ?? '',
    status: invoiceStatus(inv),
  };
}

const planOr404 = (id: string) => {
  const plan = db.get().plans.find((p) => p.id === id);
  if (!plan) throw new MockHttpError('NOT_FOUND', 404, 'Plan not found');
  return plan;
};

function subscriptionView(state: MockDb, tenantId: string): AdminSubscription | null {
  const sub = state.subscriptions[tenantId];
  const plan = sub && state.plans.find((p) => p.id === sub.planId);
  if (!sub || !plan) return null;
  return {
    ...sub,
    planName: plan.name,
    priceMonthly: plan.priceMonthly,
    currency: plan.currency,
  };
}

/** Suspend businesses whose invoice is overdue past the grace days (autoSuspend on). */
export function runBilling() {
  convertEndedTrials();
  issueDueInvoices();
  suspendOverdue();
}

/** A trial with a plan becomes a paying, active business when it ends: first invoice issued. */
function convertEndedTrials() {
  const state = db.get();
  const now = new Date().toISOString();
  const ended = state.tenants.filter((t) => {
    const end = state.tenantMeta[t.id]?.trialEndsAt;
    return t.status === 'TRIAL' && end && end <= now && state.subscriptions[t.id];
  });
  if (ended.length === 0) return;
  db.update((d) => {
    for (const { id } of ended) {
      const t = d.tenants.find((x) => x.id === id)!;
      t.status = 'ACTIVE';
      const { trialEndsAt: _trial, ...meta } = d.tenantMeta[t.id]!;
      d.tenantMeta[t.id] = meta;
      audit(d, BILLING, t, 'STATUS_CHANGED', `Trial ended: ${t.name} is now active`, {
        before: { status: 'TRIAL' },
        after: { status: 'ACTIVE' },
      });
      issueInvoice(d, BILLING, t);
    }
  });
}

/** Monthly invoices for active businesses whose next invoice date has come. */
function issueDueInvoices() {
  const state = db.get();
  const now = new Date().toISOString();
  const due = state.tenants.filter(
    (t) => t.status === 'ACTIVE' && (state.subscriptions[t.id]?.nextInvoiceAt ?? now) < now,
  );
  if (due.length === 0) return;
  db.update((d) => {
    for (const { id } of due)
      issueInvoice(
        d,
        BILLING,
        d.tenants.find((x) => x.id === id)!,
      );
  });
}

function suspendOverdue() {
  const state = db.get();
  const now = Date.now();
  const due = state.invoices.filter((inv) => {
    const sub = state.subscriptions[inv.tenantId];
    const t = state.tenants.find((x) => x.id === inv.tenantId);
    return (
      invoiceStatus(inv, now) === 'OVERDUE' &&
      sub?.autoSuspend &&
      t?.status !== 'SUSPENDED' &&
      Date.parse(inv.dueAt) + sub.graceDays * DAY < now
    );
  });
  if (due.length === 0) return;
  db.update((d) => {
    for (const inv of due) {
      const t = d.tenants.find((x) => x.id === inv.tenantId);
      if (!t || t.status === 'SUSPENDED') continue;
      const reason = `Unpaid invoice ${inv.number}`;
      const before = { status: t.status };
      t.status = 'SUSPENDED';
      const { trialEndsAt: _trial, ...meta } = d.tenantMeta[t.id] ?? {
        createdAt: new Date().toISOString(),
      };
      d.tenantMeta[t.id] = { ...meta, suspendedReason: reason };
      audit(d, BILLING, t, 'STATUS_CHANGED', `Suspended ${t.name}: invoice overdue`, {
        before,
        after: { status: 'SUSPENDED' },
        reason,
      });
    }
  });
}

export function issueInvoice(d: MockDb, by: AdminActor, t: Tenant): StoredInvoice {
  const sub = d.subscriptions[t.id];
  const plan = sub && d.plans.find((p) => p.id === sub.planId);
  if (!sub || !plan) throw new MockHttpError('CONFLICT', 409, 'Assign a plan first');
  d.invoiceSeq += 1;
  const n = String(d.invoiceSeq).padStart(4, '0');
  const now = Date.now();
  const inv: StoredInvoice = {
    id: `inv_${n}`,
    number: `INV-${n}`,
    tenantId: t.id,
    planName: plan.name,
    periodStart: new Date(now).toISOString(),
    periodEnd: new Date(now + 30 * DAY).toISOString(),
    amount: plan.priceMonthly,
    currency: plan.currency,
    issuedAt: new Date(now).toISOString(),
    dueAt: new Date(now + 7 * DAY).toISOString(),
  };
  d.invoices.push(inv);
  sub.nextInvoiceAt = new Date(now + 30 * DAY).toISOString();
  audit(d, by, t, 'INVOICE_ISSUED', `Invoice ${inv.number} issued`, {
    after: { amount: inv.amount, currency: inv.currency },
  });
  return inv;
}

function invoiceOr404(id: string) {
  const inv = db.get().invoices.find((x) => x.id === id);
  if (!inv) throw new MockHttpError('NOT_FOUND', 404, 'Invoice not found');
  return inv;
}

export const adminBillingHandlers = [
  // ── Plans ──
  http.get(
    `${API}/admin/plans`,
    handle(({ request }) => {
      requireAdmin(request, 'billing.view');
      return json(db.get().plans);
    }),
  ),

  http.post(
    `${API}/admin/plans`,
    handle(async ({ request }) => {
      requireAdmin(request, 'billing.manage');
      const body = (await parseBody(request, adminPlanSchema)) as AdminPlanInput;
      if (db.get().plans.some((p) => p.name.toLowerCase() === body.name.toLowerCase()))
        throw fieldConflict('A plan has that name', { name: 'Name already used' });
      const plan: AdminPlan = { id: newId('plan'), ...body };
      db.update((d) => {
        d.plans.push(plan);
      });
      return json(plan, 201);
    }),
  ),

  http.patch(
    `${API}/admin/plans/:planId`,
    handle(async ({ request, params }) => {
      requireAdmin(request, 'billing.manage');
      const plan = planOr404(String(params.planId));
      const body = (await parseBody(request, adminPlanSchema)) as AdminPlanInput;
      if (
        db
          .get()
          .plans.some((p) => p.id !== plan.id && p.name.toLowerCase() === body.name.toLowerCase())
      )
        throw fieldConflict('A plan has that name', { name: 'Name already used' });
      // Price changes apply to the next invoices; tenants keep their features until reassigned.
      db.update((d) => {
        Object.assign(
          d.plans.find((p) => p.id === plan.id)!,
          body,
        );
      });
      return json(planOr404(plan.id));
    }),
  ),

  // ── Subscription per tenant ──
  http.get(
    `${API}/admin/tenants/:id/subscription`,
    handle(({ request, params }) => {
      requireAdmin(request, 'billing.view');
      const t = tenantOr404(String(params.id));
      return json(subscriptionView(db.get(), t.id));
    }),
  ),

  http.put(
    `${API}/admin/tenants/:id/subscription`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'billing.manage');
      const t = tenantOr404(String(params.id));
      const body = (await parseBody(request, adminSubscriptionSchema)) as AdminSubscriptionInput;
      const plan = planOr404(body.planId);
      const state = db.get();
      const previous = state.subscriptions[t.id];
      const changingPlan = previous?.planId !== plan.id;
      if (changingPlan) {
        const inUse = usage(state, t.id);
        const below = (['locations', 'devices', 'users'] as const).filter(
          (k) => plan.limits[k] < inUse[k],
        );
        if (below.length)
          throw new MockHttpError(
            'CONFLICT',
            409,
            `${plan.name} allows fewer ${below.join(', ')} than ${t.name} uses`,
            { reason: 'PLAN_TOO_SMALL', fields: below },
          );
      }
      db.update((d) => {
        d.subscriptions[t.id] = {
          planId: plan.id,
          graceDays: body.graceDays,
          autoSuspend: body.autoSuspend,
          nextInvoiceAt: previous?.nextInvoiceAt ?? new Date(Date.now() + 30 * DAY).toISOString(),
          custom: changingPlan ? false : (previous?.custom ?? false),
        };
        if (changingPlan) {
          // Keep features the plan editor can't offer (ATTENDANCE, ADVANCED_REPORTING).
          const kept = (d.features[t.id] ?? []).filter(
            (f) => f === 'ATTENDANCE' || f === 'ADVANCED_REPORTING',
          );
          d.features[t.id] = [...new Set([...plan.features, ...kept])] as FeatureCode[];
          d.limits[t.id] = { ...plan.limits };
        }
        audit(
          d,
          by,
          t,
          'PLAN_ASSIGNED',
          changingPlan
            ? `Plan ${plan.name} assigned${previous ? '' : ' (first plan)'}`
            : `Billing settings changed (grace ${body.graceDays} days, auto-suspend ${body.autoSuspend ? 'on' : 'off'})`,
          { before: previous, after: body },
        );
      });
      return json(subscriptionView(db.get(), t.id));
    }),
  ),

  // ── Invoices ──
  http.get(
    `${API}/admin/invoices`,
    handle(({ request }) => {
      requireAdmin(request, 'billing.view');
      runBilling();
      const url = new URL(request.url);
      const status = url.searchParams.get('status');
      const tenantId = url.searchParams.get('tenantId');
      const state = db.get();
      return json(
        state.invoices
          .map((inv) => invoiceView(state, inv))
          .filter(
            (inv) => (!status || inv.status === status) && (!tenantId || inv.tenantId === tenantId),
          )
          .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)),
      );
    }),
  ),

  http.post(
    `${API}/admin/tenants/:id/invoices`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'billing.manage');
      const t = tenantOr404(String(params.id));
      let inv: StoredInvoice | undefined;
      db.update((d) => {
        inv = issueInvoice(
          d,
          by,
          d.tenants.find((x) => x.id === t.id)!,
        );
      });
      return json(invoiceView(db.get(), inv!), 201);
    }),
  ),

  http.post(
    `${API}/admin/invoices/:invoiceId/pay`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'billing.manage');
      const inv = invoiceOr404(String(params.invoiceId));
      const body = (await parseBody(request, adminPaymentSchema)) as AdminPaymentInput;
      const status = invoiceStatus(inv);
      if (status === 'PAID' || status === 'VOID')
        throw new MockHttpError(
          'CONFLICT',
          409,
          `Invoice ${inv.number} is already ${status.toLowerCase()}`,
        );
      db.update((d) => {
        const x = d.invoices.find((y) => y.id === inv.id)!;
        x.paidAt = new Date().toISOString();
        x.paymentMethod = body.method;
        if (body.reference) x.reference = body.reference;
        const t = d.tenants.find((y) => y.id === inv.tenantId)!;
        audit(
          d,
          by,
          t,
          'INVOICE_PAID',
          `Invoice ${inv.number} paid (${body.method.replace('_', ' ').toLowerCase()})`,
          {
            after: { reference: body.reference },
          },
        );
        if (body.reactivate && t.status === 'SUSPENDED') {
          t.status = 'ACTIVE';
          const meta = d.tenantMeta[t.id];
          if (meta) d.tenantMeta[t.id] = { createdAt: meta.createdAt };
          audit(d, by, t, 'STATUS_CHANGED', `Reactivated ${t.name} after payment`, {
            before: { status: 'SUSPENDED' },
            after: { status: 'ACTIVE' },
          });
        }
      });
      return json(invoiceView(db.get(), invoiceOr404(inv.id)));
    }),
  ),

  http.post(
    `${API}/admin/invoices/:invoiceId/void`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'billing.manage');
      const inv = invoiceOr404(String(params.invoiceId));
      const { reason } = await parseBody(request, adminVoidInvoiceSchema);
      if (invoiceStatus(inv) === 'PAID' || invoiceStatus(inv) === 'VOID')
        throw new MockHttpError('CONFLICT', 409, 'Only unpaid invoices can be voided');
      db.update((d) => {
        d.invoices.find((y) => y.id === inv.id)!.voidReason = reason;
        audit(
          d,
          by,
          d.tenants.find((y) => y.id === inv.tenantId)!,
          'INVOICE_VOIDED',
          `Invoice ${inv.number} voided`,
          {
            reason,
          },
        );
      });
      return json(invoiceView(db.get(), invoiceOr404(inv.id)));
    }),
  ),

  http.get(
    `${API}/admin/billing/summary`,
    handle(({ request }) => {
      requireAdmin(request, 'billing.view');
      runBilling();
      const state = db.get();
      const views = state.invoices.map((inv) => invoiceView(state, inv));
      const overdue = views.filter((v) => v.status === 'OVERDUE');
      const mrr = state.tenants
        .filter((t) => t.status !== 'SUSPENDED')
        .reduce((n, t) => n + (subscriptionView(state, t.id)?.priceMonthly ?? 0), 0);
      return json({
        currency: 'LKR',
        mrr,
        dueAmount: views.filter((v) => v.status === 'DUE').reduce((n, v) => n + v.amount, 0),
        overdueAmount: overdue.reduce((n, v) => n + v.amount, 0),
        overdueTenants: new Set(overdue.map((v) => v.tenantId)).size,
      } satisfies AdminBillingSummary);
    }),
  ),
];
