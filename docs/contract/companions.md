# Travel companions: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 22 Dec 2026

This file is the specification of the travel companion endpoints (part 10 of the brief). The tests
in `apps/api/test/contract/` test the server against it. If the code and this file disagree, the code
is wrong.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md) and [`auth.md`](auth.md) apply here too: ids,
instants in city time (`+07:00`), JSON bodies, problem details and `Cache-Control: no-store`. Every
endpoint needs a valid session token. Without one, the answer is `401 unauthenticated`.

| Endpoint                               | What it does                                           |
| -------------------------------------- | ------------------------------------------------------ |
| `GET /v1/companions/settings`          | returns the caller's companion opt-in setting          |
| `PUT /v1/companions/settings`          | updates the caller's companion opt-in setting          |
| `GET /v1/companions`                   | lists opted-in companions with AI match scores         |
| `GET /v1/companions/blocks`            | lists the users blocked by the caller                  |
| `POST /v1/companions/{userId}/block`   | blocks a user so neither sees the other as a companion |
| `DELETE /v1/companions/{userId}/block` | unblocks a previously blocked user                     |
| `POST /v1/companions/{userId}/report`  | reports a user for abuse or spam                       |
| `GET /v1/ops/companion-reports`        | lists companion reports for an admin                   |

## 2. Privacy and model rules

- Only users whose `optIn` is `true` appear in `GET /v1/companions`. By default, `optIn` is `false`.
- The caller never appears in their own `GET /v1/companions` list.
- If user A blocks user B, neither A nor B appears in the other's `GET /v1/companions` list.
- `email` is never returned in any companion or block list response.
- When computing the AI match score, the backend sends **only interests** (the caller's `interests`
  and each candidate's `interests` with an opaque index) to the model. A user's `displayName`,
  `email`, or `id` never reaches the model or any log line.
- When the model is not configured or fails to return valid JSON, the backend falls back to a
  deterministic interest-overlap score so the endpoint remains available.

## 3. `GET /v1/companions/settings` and `PUT /v1/companions/settings`

- `GET /v1/companions/settings` returns `200`:

```json
{
  "optIn": false
}
```

- `PUT /v1/companions/settings` takes `{ "optIn": true }` (boolean, required, no unknown fields).
- Invalid body or non-boolean `optIn` returns `400 validation`.
- Returns `200` with `{ "optIn": true }`.

## 4. `GET /v1/companions`

Returns `200`:

```json
{
  "items": [
    {
      "userId": "u-2b3c4d5e",
      "displayName": "Binh",
      "interests": ["history", "street_food"],
      "matchScore": 85,
      "matchReason": "Cả hai cùng thích lịch sử và ẩm thực đường phố.",
      "matchSource": "ai"
    }
  ]
}
```

- `matchScore`: integer from `0` to `100`.
- `matchReason`: short explanation based on interests only.
- `matchSource`: `"ai"` when scored by the model, `"fallback"` when computed deterministically.
- Sorted by `matchScore` descending, then `displayName` ascending.

## 5. Blocking: `GET /v1/companions/blocks`, `POST /v1/companions/{userId}/block`, `DELETE /v1/companions/{userId}/block`

- `GET /v1/companions/blocks` returns `200`:
  `{ "items": [{ "userId": "...", "displayName": "...", "createdAt": "2026-12-22T14:00:00+07:00" }] }`,
  newest first.
- `POST /v1/companions/{userId}/block`:
  1. `401 unauthenticated`.
  2. `400 validation` if `userId` is not a valid id (`^[a-z0-9-]{1,64}$`) or equals the caller's id.
  3. `404 not-found` if no user has `userId`.
  4. `204` (idempotent).
- `DELETE /v1/companions/{userId}/block`:
  1. `401 unauthenticated`.
  2. `400 validation` if `userId` is not a valid id.
  3. `204` (idempotent).

## 6. Reporting: `POST /v1/companions/{userId}/report` and `GET /v1/ops/companion-reports`

- `POST /v1/companions/{userId}/report` body:
  `{ "reason": "spam", "note": "Sending repeated unsolicited messages." }`
  - `reason`: required, one of `spam`, `harassment`, `inappropriate`, `fake_profile`, `other`.
  - `note`: optional string, trimmed, 1 to 500 characters.
  - No unknown fields.
- Checks:
  1. `401 unauthenticated`.
  2. `400 validation` if `userId` is invalid or equals the caller's id.
  3. `404 not-found` if no user has `userId`.
  4. `400 validation` if body fields break a rule.
- Returns `201`:

```json
{
  "id": "cr-1a2b3c4d",
  "reporterId": "u-1a2b3c4d",
  "reportedId": "u-2b3c4d5e",
  "reason": "spam",
  "note": "Sending repeated unsolicited messages.",
  "createdAt": "2026-12-22T14:10:00+07:00"
}
```

- `GET /v1/ops/companion-reports?limit=50`: admin only (`403 forbidden` for non-admin), `limit` 1..200
  (default 50), returns `200` `{ "items": [CompanionReport, ...] }` newest first.
