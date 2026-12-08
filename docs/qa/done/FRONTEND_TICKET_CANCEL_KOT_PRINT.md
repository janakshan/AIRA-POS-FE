# Frontend ticket: removing a sent item never prints the CANCEL ticket when the kitchen screen is off

|                    |                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Severity           | **Major** (the kitchen keeps cooking food the customer no longer wants)                                               |
| Screen             | Classic till → Remove a sent item (approval with "What happens to the food?")                                         |
| Raised             | 2026-12-05, release test for 2026-12-06 (`fdc6025`)                                                                   |
| Suspected code     | `apps/web/src/features/pos/hooks/use-sale-actions.ts:146-152` (no print after `cancelItem`); `use-kot-printer.tsx:43` |
| At live-2026-11-30 | **Yes, same** (no CANCEL printing at the tag either). Not a regression                                                |

## Steps

1. Kitchen screen OFF (the restaurant's setting). Waiter seats R1, adds 2 × Chicken Kottu, Add to Table → KOT
   prints.
2. Remove one Chicken Kottu → "What happens to the food?" → _Not prepared yet_ (or Staff meal / Resell) → manager
   PIN → done.

## Expected

With the kitchen screen off the kitchen only knows what is printed, so the server's CANCEL ticket for the station
prints at the till (marked CANCEL), like SEND tickets do at Add to Table (A-407/A-408).

## Actual

Nothing prints. The server made the CANCEL ticket (KOT-MAIN-000079, KOT-MAIN-000080) with `printCount 0`. With
"Not prepared yet" the kitchen is never told to stop.

Evidence: steps.jsonl "R1: the CANCEL kitchen ticket is printed at the till…" (print jobs 0); screenshot
`qa/release-2026-12-06/evidence/10-R1-after-remove.png`.

## Suggested fix

After `cancelItem` succeeds, load the order's new `kind === 'CANCEL'` KOTs and `kotPrinter.printAtTill(...)` them
(it already does nothing when the kitchen screen is on). The Check Bills "KOT" reprint filters `kind === 'SEND'`
(`receipt-dialog.tsx:106`); decide whether CANCEL tickets belong there too.

## Fixed 2026-12-06 (working tree on top of `fdc6025`; committed 2026-12-08)

- Change: `apps/web/src/features/pos/hooks/use-sale-actions.ts`: after Remove of a sent item and after Cancel Sale, the till loads the order's unprinted CANCEL tickets and prints them, unless the kitchen screen is on. Cancel Sale waits for the print before it leaves the sale screen. The print copy (`kitchenPrintCopy`) is rendered on the Modern till, the Classic till and Current Sales.
- Unit test: `classic-sale-page.test.tsx`: remove a sent item, and cancel a saved order, each assert the CANCEL ticket was printed (both fail without the fix).
- Retest on localhost:3000 (`apps/web/e2e/release/80-fix-retest.release.ts`): F2 retest: remove Veg Kottu → CANCEL ticket printed; Cancel Sale → CANCELLED and the CANCEL ticket for Chicken Kottu printed (MAIN-000098). Report:
  `qa/release-2026-12-06/report.html#fixes`.
