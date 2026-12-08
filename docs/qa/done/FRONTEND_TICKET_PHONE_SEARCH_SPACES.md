# Frontend ticket: Current Sales doesn't find a new phone order when the number is typed with spaces

|                    |                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------ |
| Severity           | Minor                                                                                      |
| Screen             | Classic → Current Sales search                                                             |
| Raised             | 2026-12-05, release test for 2026-12-06 (`fdc6025`)                                        |
| Suspected code     | `apps/web/src/features/pos/classic/current-sales-page.tsx:109-120` (`needle` keeps spaces) |
| At live-2026-11-30 | New with this release: phone labels are saved without spaces since A-386                   |

## Steps

1. Phone order for 077 759 1206 "QA Ravi" → saved as `0777591206 · QA Ravi` (MAIN-000068).
2. Current Sales → search `0777591206` → found. Search `077 759 1206` → **not found**.

## Expected

Either form finds it (A-386 promises this for labels saved earlier with spaces; staff will type numbers both ways).

## Actual

Only the unspaced form finds new orders. Evidence: `qa/release-2026-12-06/evidence/30-phone-search-spaced.png`.

## Suggested fix

Also compare the needle with its spaces removed (`unspacedDigits(needle)`) against the label.

## Fixed 2026-12-06 (working tree on top of `fdc6025`; committed 2026-12-08)

- Change: `apps/web/src/features/pos/classic/current-sales-page.tsx`: the search text is also compared with the spaces between digits removed.
- Unit test: `classic-sale-page.test.tsx`: the phone order is found by "077 123 4567".
- Retest on localhost:3000 (`apps/web/e2e/release/80-fix-retest.release.ts`): F5 retest: phone order found by "077 759 1299" and "0777591299" (MAIN-000098). Report:
  `qa/release-2026-12-06/report.html#fixes`.
