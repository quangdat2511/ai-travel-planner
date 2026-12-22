# Your places and reviews: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 22 Dec 2026

This file is the specification of the user's places (want-to-go list, check-ins) and 1–5 star
reviews (part 3 of the brief). The tests in `apps/api/test/contract/` test the server against it.
If the code and this file disagree, the code is wrong.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md) and [`auth.md`](auth.md) apply here too:
ids, instants in city time (`+07:00`), JSON bodies, problem details and `Cache-Control: no-store`.

| Endpoint                             | What it does                                               |
| ------------------------------------ | ---------------------------------------------------------- |
| `GET /v1/me/places`                  | lists the caller's want-to-go and visited (check-in) items |
| `PUT /v1/me/want-to-go/{placeId}`    | adds a place to the caller's want-to-go list               |
| `DELETE /v1/me/want-to-go/{placeId}` | removes a place from the caller's want-to-go list          |
| `PUT /v1/me/check-ins/{placeId}`     | checks the caller in at a place (marks it as visited)      |
| `GET /v1/places/{placeId}/reviews`   | lists 1–5 star reviews for a place                         |
| `POST /v1/places/{placeId}/reviews`  | creates or updates the caller's review after a check-in    |

## 2. Place visibility

Every endpoint taking `{placeId}` checks the place first (after authentication on protected
endpoints):

1. If `{placeId}` does not match the id pattern or is not in the place catalog, the answer is
   `404 not-found`.
2. If the place has status `incomplete` and the caller is not an `admin`, the answer is
   `403 forbidden`.

## 3. Your places (`/v1/me/...`)

Every endpoint under `/v1/me/` requires a valid session (`401 unauthenticated` otherwise) and
returns `Cache-Control: no-store`.

### 3.1 `GET /v1/me/places`

Returns `200` with:

```json
{
  "wantToGo": [
    {
      "place": { "...": "PlaceView as in GET /v1/places" },
      "addedAt": "2026-12-22T14:00:00+07:00"
    }
  ],
  "visited": [
    {
      "place": { "...": "PlaceView as in GET /v1/places" },
      "visitedAt": "2026-12-22T14:05:00+07:00"
    }
  ]
}
```

- Each list is ordered newest first (`addedAt` / `visitedAt` descending), ties broken by `place.id`
  ascending.
- Incomplete places are omitted unless the caller is an `admin`.
- Each `place` includes `me: { wantToGo, visited }`.

### 3.2 `PUT /v1/me/want-to-go/{placeId}`

Idempotently adds `{placeId}` to the caller's want-to-go list.

- Checks: `401 unauthenticated` -> place visibility (`404 not-found` / `403 forbidden`).
- Returns `200` with:

```json
{
  "placeId": "bao-tang-chung-tich-chien-tranh",
  "wantToGo": true,
  "visited": false,
  "addedAt": "2026-12-22T14:00:00+07:00"
}
```

### 3.3 `DELETE /v1/me/want-to-go/{placeId}`

Idempotently removes `{placeId}` from the caller's want-to-go list.

- Checks: `401 unauthenticated` -> place visibility (`404 not-found` / `403 forbidden`).
- Returns `200` with:

```json
{
  "placeId": "bao-tang-chung-tich-chien-tranh",
  "wantToGo": false,
  "visited": false
}
```

### 3.4 `PUT /v1/me/check-ins/{placeId}`

Idempotently records a check-in (`visited`) for `{placeId}` for the caller.

- Checks: `401 unauthenticated` -> place visibility (`404 not-found` / `403 forbidden`).
- Returns `200` with:

```json
{
  "placeId": "bao-tang-chung-tich-chien-tranh",
  "wantToGo": false,
  "visited": true,
  "visitedAt": "2026-12-22T14:05:00+07:00"
}
```

## 4. Reviews (`/v1/places/{placeId}/reviews`)

### 4.1 Review object

```json
{
  "id": "rev-7c1d2e3f",
  "placeId": "bao-tang-chung-tich-chien-tranh",
  "authorId": "u-1a2b3c4d",
  "authorDisplayName": "An",
  "rating": 5,
  "comment": "Rất đáng đi, nên đi buổi sáng.",
  "createdAt": "2026-12-22T14:10:00+07:00",
  "updatedAt": "2026-12-22T14:10:00+07:00"
}
```

- `rating` is an integer from `1` to `5`.
- `comment` is a trimmed string of 1 to 1000 characters, or `null`.
- Never includes the author's email address.

### 4.2 `GET /v1/places/{placeId}/reviews`

- Authentication is optional; an invalid token still receives `401 unauthenticated`.
- Checks place visibility (`404 not-found` / `403 forbidden`).
- Returns `200` with:

```json
{
  "items": [Review],
  "averageRating": 5,
  "reviewCount": 1
}
```

- `items` are ordered newest `updatedAt` first, ties broken by `id` ascending.
- `averageRating` is `null` when `reviewCount` is `0`, otherwise the arithmetic mean rounded to 2
  decimal places.

### 4.3 `POST /v1/places/{placeId}/reviews`

Creates or updates the caller's review for `{placeId}`.

```json
{ "rating": 5, "comment": "Rất đáng đi!" }
```

- `rating`: required integer from `1` to `5`.
- `comment`: optional string or `null`. When a string is provided, it is trimmed; an empty string
  becomes `null`, and a non-empty string may be at most 1000 characters.
- No unknown fields.

Checks in this order:

1. `401 unauthenticated`: no valid session.
2. Place visibility: `404 not-found` / `403 forbidden`.
3. `403 check-in-required`: the caller has not checked in at `{placeId}`.
4. `400 validation`: invalid body or field (`rating`, `comment`, or unknown field).

Returns `201` when a new review is created, or `200` when the caller updates their existing review,
with the `Review` object.
