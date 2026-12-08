# Frontend ticket: Sales reports show LKR 0.00 on their default "All locations"

|                    |                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Severity           | **Major** (the owner's daily sales screen shows zero unless a location is picked)                                                      |
| Screen             | Reports → Sales (REP-001); the same `useReportParams` feeds the other REP-* screens                                                    |
| Raised             | 2026-12-05, release test for 2026-12-06 (`fdc6025`)                                                                                    |
| Suspected code     | `apps/web/src/features/reports/lib/period.ts:38` (`location ?? 'all'`), `packages/api-client/src/real/reports.ts:50-53` (passes it on) |
| Server             | `pos_backend` 4139e43 `reports.service.ts:82`: `query.locationId ?? ctx.locationId` → filters on a location id "all"                   |
| At live-2026-11-30 | **Yes, same code** (neither file changed in this release). Not a regression                                                            |

## Steps

1. Sign in as owner, open Reports → Sales. "Today", **All locations** (the default).

## Expected

Today's totals: 16 orders, LKR 29,723.60 (server `GET /reports/sales?from=2026-12-05&to=2026-12-05`).

## Actual

Net sales LKR 0.00, 0 orders. The screen sends `locationId=all`; the server looks for a location called "all".
Picking "Main Restaurant" shows the right total.

Evidence: `qa/release-2026-12-06/evidence/60-sales-report-all-locations.png` (zero),
`…/60-sales-report.png` (Main Restaurant, right). Server check:

```bash
curl -s 'http://localhost:3000/api/v1/reports/sales?from=2026-12-05&to=2026-12-05&locationId=all' -H "Authorization: Bearer $TOK" -H 'X-Location-Id: loc_MAIN'   # 0
curl -s 'http://localhost:3000/api/v1/reports/sales?from=2026-12-05&to=2026-12-05&locationId=loc_MAIN' -H "Authorization: Bearer $TOK" -H 'X-Location-Id: loc_MAIN'  # 16 orders
```

## Suggested fix

In the adapter, drop `locationId` when it is `'all'`. Note the server then falls back to the request's
`X-Location-Id` (one location), so a true all-locations total needs either one call per location summed in the
adapter or a backend option (e.g. omit the filter when `locationId=all`). Check REP-002…REP-006 the same way.

## Fixed 2026-12-06 (working tree on top of `fdc6025`; committed 2026-12-08)

- Change: `packages/api-client/src/real/reports.ts`: `locationId=all` is never sent. "All locations" asks the server once per location the user has and adds up the sales report (summary, by day / hour / payment / type), product sales and stock rows.
- Unit test: `real-api.test.ts`: two locations summed (hours keep their value), one picked location asks only that one.
- Retest on localhost:3000 (`apps/web/e2e/release/80-fix-retest.release.ts`): F4 retest: Sales report, Today, All locations = sum of loc_MAIN, loc_BAKERY and loc_STORE from the server. Report:
  `qa/release-2026-12-06/report.html#fixes`.
