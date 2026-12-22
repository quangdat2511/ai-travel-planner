# Reports of a problem on a stop: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 22 Dec 2026

This file is the specification of three endpoints. The tests in `apps/api/test/contract/` test the
server against it. If the code and this file disagree, the code is wrong.

A member of a group reports a problem on one stop of a plan: the place was closed, the price was
wrong, the stop was too far, or it was not a good fit. The report links to the run that built the
schedule. The team then reads what the agent did on that run (part 8 of the brief).

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md), [`auth.md`](auth.md) and
[`plans.md`](plans.md) apply here too: ids, instants in city time (`+07:00`), JSON bodies, problem
details and `Cache-Control: no-store`. Every endpoint needs a session. Without a valid session
token, the answer is `401 unauthenticated`.

| Endpoint                          | What it does                                 |
| --------------------------------- | -------------------------------------------- |
| `POST /v1/plans/{planId}/reports` | reports a problem on one stop of the plan    |
| `GET /v1/plans/{planId}/reports`  | lists the reports of the plan                |
| `GET /v1/ops/reports`             | lists the reports of all plans, for an admin |

## 2. Report

```json
{
  "id": "r-7c1d2e3f",
  "planId": "p-9e8d7c6b",
  "tripId": "t-1a2b3c4d",
  "groupId": "g-5b0f6f7e",
  "reporterId": "u-1a2b3c4d",
  "dayIndex": 0,
  "stopIndex": 1,
  "date": "2026-12-12",
  "placeId": "bao-tang-mau",
  "arrive": "09:00",
  "leave": "10:30",
  "reason": "closed",
  "note": "The gate had a sign: closed for repairs.",
  "runId": "p-9e8d7c6b.build.1a2b3c4d",
  "planRevision": 3,
  "createdAt": "2026-12-12T09:05:00+07:00"
}
```

- `reason` is `closed`, `wrong_price`, `too_far` or `not_a_fit`.
- `note` is the text of the reporter, or `null`.
- `date`, `placeId`, `arrive` and `leave` copy the stop at the time of the report. A later edit of
  the schedule does not change them. `planRevision` is the revision of the plan at
  that time.
- `runId` is the run that built the schedule: the newest run of the plan in the phase
  `build_schedule`. A plan without such a run (manual mode) uses its newest `save` run. A plan with
  no run at all gives `null`. Runs are described in section 4 of [`ops.md`](ops.md).

## 3. `POST /v1/plans/{planId}/reports`

```json
{ "dayIndex": 0, "stopIndex": 1, "reason": "closed", "note": "Closed for repairs." }
```

- `dayIndex` and `stopIndex`: required integers, 0 or more. They name a stop of the current
  schedule of the plan.
- `reason`: required, one of the four reasons of section 2.
- `note`: optional string, trimmed, 1 to 500 characters.
- No unknown fields.

The checks are in this order:

1. `401 unauthenticated`.
2. `404 plan-not-found`, with the rules of `GET /v1/plans/{planId}`: a draft is private to its
   creator, and a saved plan is visible to the members of its group.
3. `409 invalid-plan-state`: the plan has no schedule yet.
4. `400 validation`: a field breaks its rule, or no stop of the schedule has the two indexes. The
   error names the parameter: `dayIndex`, `stopIndex`, `reason`, `note`, or the unknown field.

The answer is `201` with the Report.

The server writes the log line `report.created` with the `planId` and the `runId` of the report. Its
`attrs` are `reportId`, `reason`, `placeId`, `dayIndex` and `stopIndex`. The note is never in a log
line. So `GET /v1/ops/logs?id=<runId>` shows the report beside the steps of the run. A report never
reaches the model.

## 4. `GET /v1/plans/{planId}/reports`

- Checks: `401 unauthenticated` -> `404 plan-not-found` (the rules of section 3).
- Returns `200` with `{ "items": [Report, ...] }`, oldest first: every report of the plan, by any
  member.

## 5. `GET /v1/ops/reports?limit=50`

- Access: the rules of section 2 of [`ops.md`](ops.md). No session gives `401 unauthenticated`. A
  `traveler` or `business` account gets `403 forbidden`. A method other than `GET` gets
  `405 method-not-allowed` with `Allow: GET`.
- `limit`: a whole number from 1 to 200. The default is 50. Another value gives `400 validation` on
  the parameter `limit`.
- Returns `200` with `{ "items": [Report, ...] }`, newest first, at most `limit` reports of all
  plans.
