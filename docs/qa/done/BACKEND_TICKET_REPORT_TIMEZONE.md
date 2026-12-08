# Backend ticket: reports and dashboard use UTC instead of the business's time zone

|                |                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------- |
| Frontend ref   | Sales report "Sales by hour"; FE workaround in `packages/api-client/src/real/reports.ts`      |
| Priority       | High: owners see wrong hours, and late-night sales land on the wrong day                      |
| Raised         | 2026-11-27                                                                                    |
| Status         | **Fixed** — server verified 2026-11-28 in the Dev tenant; frontend shift removed the same day |
| Server checked | `pos_backend` `40e62b9` (`src/modules/reports/reports.service.ts`)                            |

## What the owner sees

On the deployed site at 6:51 PM (Asia/Colombo) on 27 Nov, Sales report → "Sales by hour" showed bars
at 09, 10, 11, 12 and 13. Those are UTC hours. The sales were really made between 2:30 PM and
7:30 PM local time: the "13" bar is 6:30–7:30 PM.

## Cause

`Order.paidAt` is `timestamptz`, and every report groups and filters it in UTC:

1. **Period bounds.** `parseDateBounds()` turns `from` / `to` into `YYYY-MM-DDT00:00:00Z` and
   `T23:59:59.999Z`. In Asia/Colombo (UTC+5:30) a report for 27 Nov covers **27 Nov 5:30 AM → 28 Nov
   5:29 AM**. A sale at 1 AM counts towards the previous day.
   Used by `getSalesReport`, `getProductsReport`, `getLocationsReport`, `getStockReport` and
   `getVoidsReport`.
2. **Dashboard "today".** `getTodayBounds(timezone)` takes the right local date, then treats it as
   UTC midnight (comment: "Phase-1 approximation"), so it has the same 5:30 AM shift.
   Used by `getDashboardSummary` and `getDashboardLocations` (`GET /dashboard/summary`,
   `GET /dashboard/locations`).
3. **Hour buckets.** `getSalesReport.byHour` uses `EXTRACT(HOUR FROM o."paidAt")`, which gives the
   hour in the DB session time zone (UTC).
4. **Day buckets.** `getSalesReport.byDay` and `getLocationsReport` use `DATE(o."paidAt")`, which
   gives the UTC date.

## Requested changes

Use the tenant's time zone (`Tenant.timezone`, default `Asia/Colombo`) everywhere a report turns a
timestamp into a date or hour, or a date into a timestamp.

### 1. Period bounds (all `/reports/*` and `/dashboard/*`)

`from` / `to` are local calendar dates. The bounds are local midnight converted to UTC:

```
start = <from> 00:00 in tenant tz   → 2026-11-27 → 2026-11-26T18:30:00Z
end   = <to + 1 day> 00:00 in tenant tz, exclusive (paidAt < end)
```

Either compute this in SQL:

```sql
AND o."paidAt" >= (${from}::date)::timestamp AT TIME ZONE ${tz}
AND o."paidAt" <  ((${to}::date + 1)::timestamp) AT TIME ZONE ${tz}
```

or in TypeScript with a time-zone-aware helper (not `new Date(day + 'T00:00:00Z')`). Replace
`getTodayBounds` with the same helper for the dashboard.

Use an exclusive end (`<` next midnight) rather than `<= 23:59:59.999`.

### 2. Buckets in local time

```sql
EXTRACT(HOUR FROM o."paidAt" AT TIME ZONE ${tz})::int AS "hour"   -- byHour
DATE(o."paidAt" AT TIME ZONE ${tz})                   AS "day"    -- byDay, locations report
```

Use the same expression in `GROUP BY`. `byHour[].hour` is then 0–23 **local**, and `byDay[].day` is
the local date.

### 3. Document it

In `/api/docs-json`, say that `from` / `to` are dates in the tenant's time zone, and that `hour` /
`day` in the sales report are local.

## Acceptance

With tenant timezone `Asia/Colombo`:

- [ ] An order paid at `2026-11-27T09:15:00Z` (2:45 PM local) appears in `byHour` with `hour: 14`.
- [ ] An order paid at `2026-11-26T20:00:00Z` (1:30 AM on 27 Nov local) is counted in
      `GET /reports/sales?from=2026-11-27&to=2026-11-27`, appears under `byDay` `2026-11-27`, and is
      **not** counted for `from=to=2026-11-26`.
- [ ] An order paid at `2026-11-27T19:00:00Z` (12:30 AM on 28 Nov local) is **not** counted for
      27 Nov.
- [ ] `GET /dashboard/summary` at 1 AM local includes sales made since local midnight, not since
      5:30 AM the previous day.
- [ ] The products, locations, stock and voids reports use the same bounds.

## Frontend status

Until this is fixed, the real adapter (`realReports` → `byHour`, tagged `BE-GAP B13`) adds the
tenant's UTC offset to each `byHour` bucket. In Asia/Colombo the bars start at :30 ("2:30 PM",
"3:30 PM") because one UTC hour spans two local hours. The frontend can't fix the day bounds or
`byDay`; they stay off by 5½ hours until the server changes.

**Deploy note:** when item 2 ships, the frontend shift must be removed in the same release (delete
`localHour` in `packages/api-client/src/real/reports.ts`), or the hours are shifted twice. Tell the
frontend team before deploying.
