# Frontend ticket: a delivery can carry the Delivery charge twice

|                    |                                                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Severity           | **Major** (the customer is overcharged Rs 500; the server accepts both)                                                                      |
| Screen             | Classic till → Delivery → Charges                                                                                                            |
| Raised             | 2026-12-05, release test for 2026-12-06 (`fdc6025`)                                                                                          |
| Suspected code     | `apps/web/src/features/pos/components/charge-dialog.tsx:335` (offers every charge type); `use-pos-controller.ts:105-127` (A-278 auto charge) |
| At live-2026-11-30 | Probably yes: the automatic charge (A-278) is the same at the tag; the Charges box was rebuilt in this release (A-396) and still offers it   |

## Steps

1. Cashier → Delivery → phone + address → Grilled Chicken, 2 × Coca Cola.
2. The Delivery charge (Rs 500) is added by itself (A-278) and shows under "On this sale".
3. Open Charges → tap **Delivery** under "Add a charge".
4. Pay cash.

## Expected

A charge that is already on the sale isn't offered again (or tapping it says it's already there).

## Actual

A second Delivery charge is added. MAIN-000064 was charged 2 × Rs 500 (`chargesAmount 100000`), paid, and the
server accepted both.

Evidence: `qa/release-2026-12-06/evidence/30-delivery-charges-box.png`, `…/30-delivery-cart.png`.

## Suggested fix

In the Charges box, hide or disable fixed charge types (DELIVERY, PACKAGING) that are already applied; the
server could also refuse a second adjustment with the same `chargeCode` on one order (backend, optional).

## Fixed 2026-12-06 (working tree on top of `fdc6025`; committed 2026-12-08)

- Change: `apps/web/src/features/pos/components/charge-dialog.tsx`: a charge type already on the sale (Delivery, Packaging, …; not Service or Other) shows "On this sale" and its option is disabled.
- Unit test: `pos-home-page.test.tsx`: after Delivery is added, the Delivery option is disabled and Packaging is still open.
- Retest on localhost:3000 (`apps/web/e2e/release/80-fix-retest.release.ts`): F3 retest: delivery sale → Charges: Delivery shows "On this sale", option disabled. Report:
  `qa/release-2026-12-06/report.html#fixes`.
