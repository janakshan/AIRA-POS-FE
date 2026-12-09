# Frontend ticket OFFLINE-19: X report offline shows "Something went wrong"

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                       |
| -------- | ------------------------------------------------------------------------------------- |
| Side     | **Frontend**                                                                          |
| Priority | P3                                                                                    |
| Raised   | 2026-12-09                                                                            |
| Found by | `30-day.offline.ts` (`evidence/30-x-report-offline.png`)                              |
| Code     | `offline/wrap.ts` (`reports.x` not wrapped); `day-end/components/x-report-dialog.tsx` |

## What happens

Tools → X report while offline: "Something went wrong · Can't reach the server. Check your connection.
NETWORK_ERROR · Try again". FRONTEND_TICKET_OFFLINE_06 asks for a provisional X report from the till ("Not yet
uploaded"), or at least a calm "needs the connection" state.

## Acceptance

- [x] Offline: the X report shows the till's own figures marked provisional, or a plain "needs the connection" message.

## Fixed 2026-12-09 (verified)

Offline the X report shows "Offline: the full X report needs the internet. These are this till's own figures so far, not final." with float, cash sales, refunds, expected. e2e `30-day` X report offline and online steps pass.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
