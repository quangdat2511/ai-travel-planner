# Trips, two-step confirmation and saved plans: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 8 Dec 2026

This file is the specification of nine endpoints for trips and plans. The tests in
`apps/api/test/contract/` test the server against it. If the code and this file disagree, the code
is wrong. To change this file, change it in its own commit that says why, in the same pull request as
the matching test change.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md), [`auth.md`](auth.md), and
[`groups.md`](groups.md) apply here too: ids, money in whole dong, instants in city time
(`Asia/Ho_Chi_Minh`, `+07:00`), JSON bodies, problem details, and `Cache-Control: no-store`. Every
endpoint of this file needs a session. Without a valid session token, the answer is
`401 unauthenticated`.

| Endpoint                                 | What it does                                                      |
| ---------------------------------------- | ----------------------------------------------------------------- |
| `POST /v1/groups/{groupId}/trips`        | creates a trip for a group                                        |
| `GET /v1/groups/{groupId}/trips`         | lists the trips of a group                                        |
| `GET /v1/trips/{tripId}`                 | returns one trip                                                  |
| `POST /v1/trips/{tripId}/plans`          | starts planning: the agent proposes places, or a manual draft     |
| `GET /v1/trips/{tripId}/plans`           | lists saved plans of the trip and the caller's own drafts         |
| `GET /v1/plans/{planId}`                 | returns one plan (drafts are visible only to their creator)       |
| `POST /v1/plans/{planId}/confirm-places` | confirmation 1: pins and removes places, builds a draft schedule  |
| `PUT /v1/plans/{planId}`                 | edits the draft, or the saved schedule together with the group    |
| `POST /v1/plans/{planId}/save`           | confirmation 2: validates V1–V5, computes cost, shares with group |

## 2. Privacy of drafts before Save

Nothing reaches other group members before `POST /v1/plans/{planId}/save` succeeds:

- A plan in `proposed` or `draft` status is private to `createdBy`.
- For any other user—including another member of the same group—`GET /v1/plans/{planId}`,
  `POST /v1/plans/{planId}/confirm-places`, `PUT /v1/plans/{planId}`, and
  `POST /v1/plans/{planId}/save` return `404 plan-not-found` with the exact same body as for an id
  that no plan has.
- `GET /v1/trips/{tripId}/plans` returns all `saved` plans of the trip plus the caller's own
  `proposed` and `draft` plans. It never includes another member's `proposed` or `draft` plans.

## 3. Errors

These endpoints use the slugs of `get-places.md`, `auth.md`, and `groups.md`, plus:

| Slug                 | Status | Title              | When                                                                   |
| -------------------- | ------ | ------------------ | ---------------------------------------------------------------------- |
| `trip-not-found`     | 404    | Trip not found     | no trip has the id, or the caller is not a member of its group         |
| `plan-not-found`     | 404    | Plan not found     | no plan has the id, caller is outside group, or private to creator     |
| `invalid-plan-state` | 409    | Invalid plan state | action is invalid for the plan's status, or `Idempotency-Key` conflict |
| `edit-conflict`      | 409    | Edit conflict      | the edit started from an old `revision`. The body has `currentPlan`    |
| `plan-invalid`       | 422    | Plan breaks a rule | the schedule breaks one or more of validator rules `V1`–`V5`           |
| `rate-limited`       | 429    | Too many requests  | caller has reached the daily limit of new plans                        |
| `model-unavailable`  | 503    | Model unavailable  | the model provider refused or failed a call, after the retries below   |

A model provider can refuse a call for a short time. For example, a free tier answers HTTP 429
after a few calls in one minute. If a model call answers HTTP 429, 500, 502, 503 or 504, the server
waits and calls again. It calls again up to 4 times, after waits of 10, 15, 20 and 20 seconds. If
less than 5 seconds of the 90-second agent limit remain after a wait, the server does not wait. If
the call still fails, or fails in another way, the endpoint answers `503 model-unavailable`. If the
provider gave an HTTP status, the `detail` names it. The `detail` never holds the text of the
provider or a key.

A plan shares 2 repair rounds, 12 tool calls, and 90 seconds of agent time across place proposal and
schedule generation. The server carries the usage forward with the plan. Time spent waiting for the
user to confirm places does not count. The agent discards replies received at or after its deadline
and returns its best draft with a warning when a limit is reached.

For `plan-invalid`, each entry in `errors` has `parameter` (the path in the schedule, such as
`days[0].stops[0].placeId`) and `detail` starting with the rule name (`V1`, `V2`, `V3`, `V4`, or
`V5`), e.g. `"V2: ..."`.

## 4. Resources

### Trip

```json
{
  "id": "t-1a2b3c4d",
  "groupId": "g-5b0f6f7e",
  "title": "Saigon Weekend",
  "startDate": "2026-12-12",
  "endDate": "2026-12-13",
  "createdBy": "u-1a2b3c4d",
  "createdAt": "2026-12-08T14:00:00+07:00"
}
```

| Field       | Type   | Meaning                                              |
| ----------- | ------ | ---------------------------------------------------- |
| `id`        | string | id of the trip (`[a-z0-9-]{1,64}`)                   |
| `groupId`   | string | id of the group that owns the trip                   |
| `title`     | string | 1 to 100 characters                                  |
| `startDate` | string | first date of the trip (`YYYY-MM-DD`, city time)     |
| `endDate`   | string | last date of the trip (`YYYY-MM-DD`, `>= startDate`) |
| `createdBy` | string | user id of the member who created the trip           |
| `createdAt` | string | instant when the trip was created (`+07:00`)         |

### Plan

```json
{
  "id": "p-9e8d7c6b",
  "tripId": "t-1a2b3c4d",
  "groupId": "g-5b0f6f7e",
  "createdBy": "u-1a2b3c4d",
  "status": "draft",
  "mode": "agent",
  "revision": 2,
  "updatedBy": "u-1a2b3c4d",
  "prompt": "Street food and museums",
  "proposedPlaces": [
    { "placeId": "bao-tang-mau", "reason": "Matches history interest", "score": 8.5 }
  ],
  "dayFrame": "Morning culture, afternoon cafe, evening food",
  "pinnedPlaceIds": ["bao-tang-mau"],
  "removedPlaceIds": ["cho-dem-vi-du"],
  "schedule": {
    "days": [
      {
        "date": "2026-12-12",
        "stops": [
          {
            "placeId": "bao-tang-mau",
            "arrive": "09:00",
            "leave": "10:30",
            "items": [{ "memberId": "u-1a2b3c4d", "itemId": "bao-tang-mau-ticket" }]
          }
        ]
      }
    ]
  },
  "cost": {
    "perMember": [{ "memberId": "u-1a2b3c4d", "totalVnd": 40000 }],
    "totalVnd": 40000,
    "stops": [
      {
        "dayIndex": 0,
        "stopIndex": 0,
        "date": "2026-12-12",
        "placeId": "bao-tang-mau",
        "perMember": [{ "memberId": "u-1a2b3c4d", "totalVnd": 40000 }],
        "totalVnd": 40000
      }
    ]
  },
  "warnings": [],
  "createdAt": "2026-12-08T14:05:00+07:00",
  "updatedAt": "2026-12-08T14:06:00+07:00",
  "savedAt": null
}
```

- `status` is `"proposed"`, `"draft"`, or `"saved"`.
- `mode` is `"agent"` or `"manual"` (section 5.4). Both modes use the same data, the same
  `compute_cost` and the same validator (V1–V5) at Save.
- In agent mode, `proposedPlaces` has 8 to 12 entries. In manual mode, it is empty. Each entry has
  `placeId`, `reason`, and an optional `score` (a number from `0` to `10` when returned by the
  model).
- `revision` is an integer. It is 1 when the plan is created. Each write of the plan adds 1:
  confirm-places, each edit, and Save. A replayed Save writes nothing and adds nothing.
- `updatedBy` is the id of the member whose write made the current revision. It is `createdBy`
  until another member edits the saved schedule (section 5.8).
- `schedule` and `cost` are `null` while `status` is `"proposed"`. They are also `null` in a manual
  draft before its first edit.
- `cost` is always computed by `compute_cost` from the shared dataset menu; never from model output.
- `savedAt` is `null` until `POST /v1/plans/{planId}/save` succeeds, then an instant (`+07:00`).

## 5. Endpoints

### 5.1 `POST /v1/groups/{groupId}/trips`

```json
{ "title": "Saigon Weekend", "startDate": "2026-12-12", "endDate": "2026-12-13" }
```

- `title`: required string, trimmed, 1 to 100 characters.
- `startDate`, `endDate`: required `YYYY-MM-DD`, `startDate <= endDate`, span at most 31 days.
- No unknown fields allowed.
- Checks: `401 unauthenticated` -> `404 group-not-found` -> `400 validation`.
- Returns `201` with the Trip.

### 5.2 `GET /v1/groups/{groupId}/trips`

- Checks: `401 unauthenticated` -> `404 group-not-found`.
- Returns `200` with `{ "items": [Trip, ...] }`, oldest first.

### 5.3 `GET /v1/trips/{tripId}`

- Checks: `401 unauthenticated` -> `404 trip-not-found`.
- Returns `200` with the Trip.

### 5.4 `POST /v1/trips/{tripId}/plans`

Starts planning for `tripId`. Accepts an optional `Idempotency-Key` header (1 to 128 visible ASCII
characters).

```json
{ "prompt": "Street food and museums", "mode": "agent" }
```

- `prompt`: optional string, trimmed, 1 to 1000 characters if provided. No unknown fields.
- `mode`: optional, `"agent"` (the default) or `"manual"`. Another value gives `400 validation` on
  `mode`.
- In manual mode, a person builds the schedule. The server calls no model and does not count the
  plan against the daily limit, so the checks end at `400 validation`. It stores a Plan in `draft`
  status with no proposed places and no schedule, and returns `201`. The creator builds the schedule
  with `PUT /v1/plans/{planId}` and saves it with `POST /v1/plans/{planId}/save`. The rules below
  about the agent apply to agent mode only. Idempotency applies to both modes, and the normalized
  body includes `mode`.
- Checks: `401 unauthenticated` -> `404 trip-not-found` -> `400 validation` -> `429 rate-limited` (only when creating a new plan, not on `Idempotency-Key` replay) -> `503 model-unavailable`.
- With `503 model-unavailable`, no plan is stored. The attempt still counts toward the daily limit,
  because the server called the model.
- **Idempotency**: if `Idempotency-Key` is provided and a plan already exists for
  `(tripId, caller.userId, Idempotency-Key)`:
  - if the normalized request body matches, returns `200` with the existing Plan without running the
    agent a second time;
  - if the normalized request body differs, returns `409 invalid-plan-state`.
- Otherwise, calls the agent to propose 8–12 places and an optional `dayFrame`, stores a new Plan in
  `proposed` status, and returns `201` with the Plan.

### 5.5 `GET /v1/trips/{tripId}/plans`

- Checks: `401 unauthenticated` -> `404 trip-not-found`.
- Returns `200` with `{ "items": [Plan, ...] }`, oldest first, containing all `saved` plans of the
  trip and the caller's own `proposed`/`draft` plans.

### 5.6 `GET /v1/plans/{planId}`

- Checks: `401 unauthenticated` -> `404 plan-not-found` (if missing, caller not in group, or
  `status !== "saved"` and `createdBy !== caller.userId`).
- Returns `200` with the Plan.

### 5.7 `POST /v1/plans/{planId}/confirm-places`

First confirmation: the caller pins and/or removes places from `proposedPlaces` and confirms.

```json
{
  "pinnedPlaceIds": ["bao-tang-mau"],
  "removedPlaceIds": ["cho-dem-vi-du"]
}
```

- `pinnedPlaceIds`: optional array of place ids (default `[]`). Each id must be in `proposedPlaces`.
- `removedPlaceIds`: optional array of place ids (default `[]`). Each id must be in `proposedPlaces`.
- No id may appear in both `pinnedPlaceIds` and `removedPlaceIds`.
- At least one place from `proposedPlaces` must remain after removing `removedPlaceIds`.
- No unknown fields allowed.
- Checks: `401 unauthenticated` -> `404 plan-not-found` -> `409 invalid-plan-state` (if `saved`) ->
  `400 validation` -> `503 model-unavailable`.
- With `503 model-unavailable`, the public plan does not change. A `proposed` plan stays `proposed`,
  and the caller can send the same confirmation again with the remaining agent budget.
- If confirmation for the same plan is already running, returns `409 invalid-plan-state` while that
  request is in flight.
- If `status === "draft"` and `pinnedPlaceIds`/`removedPlaceIds` match the already-confirmed sets,
  returns `200` with the existing draft without running the agent again. If they differ on a `draft`,
  returns `409 invalid-plan-state`.
- Otherwise, calls the agent to build a draft schedule with all `pinnedPlaceIds` included and all
  `removedPlaceIds` excluded, computes cost via `compute_cost` (or `null` if V1 fails), sets
  `status = "draft"`, and returns `200` with the Plan.

### 5.8 `PUT /v1/plans/{planId}`

Edits the schedule. Before Save, only the creator edits the private draft. After Save, every member
of the group can edit the shared schedule. This is editing together: two members can edit the same
schedule at once, and the server never drops one edit without a warning.

```json
{
  "schedule": { "days": [...] },
  "revision": 2
}
```

- `schedule`: required, must pass `parsePlan` schema validation and every `day.date` in
  `schedule.days` must fall within the trip's `[startDate, endDate]` range (inclusive). No unknown
  fields. Any out-of-range day date fails with `400 validation` on `schedule.days[i].date`.
- `revision`: the `revision` of the plan that the caller started to edit from. An integer, 1 or
  more. It is optional for a draft and required for a saved plan.
- Checks: `401 unauthenticated` -> `404 plan-not-found` -> `409 invalid-plan-state` (if
  `status === "proposed"`) -> `400 validation` -> the checks of the status, below.
- A draft:
  - If `revision` is given and is not the current `revision`, returns `409 edit-conflict`.
  - Recomputes `cost` via `compute_cost` if V1 references pass (otherwise `cost` is `null`), updates
    `schedule` and `updatedAt`, adds 1 to `revision`, and returns `200` with the Plan. The plan
    remains private (`draft`).
  - If Save completes before an in-flight edit is written, the edit returns
    `409 invalid-plan-state` and the shared schedule stays as saved.
- A saved plan:
  - Without `revision`, returns `409 invalid-plan-state`. The caller must say which revision the
    edit started from.
  - If `revision` is not the current `revision`, returns `409 edit-conflict`. Another member wrote
    the schedule first.
  - Runs validator V1–V5 the same way as Save (section 5.9), with the group's current budget and
    member spending caps. Any violation returns `422 plan-invalid`, and nothing changes. A shared
    schedule always passes the validator.
  - Computes `cost` via `compute_cost`, stores `schedule` and `cost`, sets `updatedBy` to the
    caller and `updatedAt` to now, adds 1 to `revision`, and returns `200` with the Plan. `status`
    stays `saved`, and `savedAt` does not change.
- If two edits of the same revision arrive at once, the first write wins. The other one returns
  `409 edit-conflict`.
- The body of `409 edit-conflict` is a problem details object with one more field, `currentPlan`:
  the Plan as it is now. The server never merges two edits. The client shows the other member's
  change, and the caller decides: keep the new schedule, or send the own change again with the new
  `revision`.

### 5.9 `POST /v1/plans/{planId}/save`

Second confirmation (Save): validates the schedule against V1–V5, computes cost, and shares the
plan with the group.

```json
{
  "schedule": { "days": [...] }
}
```

- Body is optional. If omitted or `{}` (empty object), the plan's current `schedule` is validated and
  saved. If `schedule` is provided, it must pass `parsePlan` schema validation and becomes the saved
  schedule. No unknown fields.
- V5 uses available hourly rain probabilities for today and the next six days in
  Asia/Ho_Chi_Minh, fetched for Save (and saved-plan edits in section 5.8) with a short in-memory
  cache. If the forecast source times out or fails and no cached forecast is available, the server
  logs a warning and proceeds without forecast data rather than returning `500 internal`. An hour
  without a forecast has no rain probability to check.
- Checks:
  1. `401 unauthenticated`
  2. `404 plan-not-found` (if missing, caller not in group, or `status !== "saved"` and
     `createdBy !== caller.userId`)
  3. `409 invalid-plan-state` (if `status === "proposed"`, because places have not been confirmed)
  4. If `status === "saved"`:
     - if `schedule` is omitted or equals the saved `schedule`, returns `200` with the saved Plan
       (idempotent replay; only one plan is shared);
     - if `schedule` differs from the saved `schedule`, returns `409 invalid-plan-state`.
  5. `400 validation` if the body or `schedule` fails schema validation, or if any `day.date` in
     `schedule.days` falls outside the trip's `[startDate, endDate]` range (reported on
     `schedule.days[i].date`). If the body has no `schedule` and the draft has none yet (a manual
     draft before its first edit), the error is on `schedule`.
  6. `422 plan-invalid` if `validatePlan` (V1–V5) returns any violation, using the group's current
     budget and member spending caps from the database. `errors` lists each violation with its rule
     (`V1`–`V5`) in `detail`.
- Computes `cost` via `compute_cost`, sets `status = "saved"`, `warnings = []`, `savedAt = now`, and
  returns `200` with the Plan.
- For overlapping Save requests, the first successful write fixes the shared schedule. Later
  requests follow the saved-plan replay rules above. If the stored draft changes during a Save
  without a replacement schedule, returns `409 invalid-plan-state` so the creator can review the
  new draft before confirming it.
