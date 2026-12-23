# Posts, business ads, likes and comments: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 23 Dec 2026

This file is the specification of travel moment posts, admin-approved business advertisements,
likes and comments (issue #84, scope 9). The tests in `apps/api/test/contract/` test the server
against it. If the code and this file disagree, the code is wrong.

Business advertisements never reach the planning agent (brief, "Out of scope"). The agent has no
tool that reads posts or advertisements.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md) and [`auth.md`](auth.md) apply here too:
ids, instants in city time (`+07:00`), JSON bodies, problem details and `Cache-Control: no-store`.

| Endpoint                           | What it does                                                       |
| ---------------------------------- | ------------------------------------------------------------------ |
| `GET /v1/posts`                    | lists approved posts, the caller's own posts, or (admin) by status |
| `POST /v1/posts`                   | creates a travel moment or (business only) a pending advertisement |
| `GET /v1/posts/{postId}`           | reads one post if visible to the caller                            |
| `DELETE /v1/posts/{postId}`        | deletes a post (author or admin)                                   |
| `POST /v1/posts/{postId}/approve`  | approves a business advertisement (admin only)                     |
| `POST /v1/posts/{postId}/reject`   | rejects a business advertisement (admin only)                      |
| `PUT /v1/posts/{postId}/like`      | likes an approved post (idempotent)                                |
| `DELETE /v1/posts/{postId}/like`   | removes the caller's like from an approved post (idempotent)       |
| `GET /v1/posts/{postId}/comments`  | lists comments on a visible post                                   |
| `POST /v1/posts/{postId}/comments` | adds a comment to an approved post                                 |

Every response under `/v1/posts` has `Cache-Control: no-store`.

## 2. Problem types

In addition to the standard problem types in `get-places.md` and `auth.md`:

| Slug                 | Status | Title              | When                                                      |
| -------------------- | ------ | ------------------ | --------------------------------------------------------- |
| `invalid-post-state` | 409    | Invalid post state | Approving or rejecting a post that is not a business `ad` |

## 3. Data shapes

### 3.1 Post object

```json
{
  "id": "post-7c1d2e3f",
  "kind": "moment",
  "status": "approved",
  "authorId": "u-1a2b3c4d",
  "authorDisplayName": "An",
  "authorRole": "traveler",
  "content": "Buổi sáng ở Bảo tàng Chứng tích Chiến tranh rất yên tĩnh.",
  "placeId": "bao-tang-chung-tich-chien-tranh",
  "placeName": "Bảo tàng Chứng tích Chiến tranh",
  "photoUrl": null,
  "likeCount": 2,
  "commentCount": 1,
  "likedByMe": false,
  "reviewedAt": null,
  "rejectionReason": null,
  "createdAt": "2026-12-23T19:00:00+07:00"
}
```

- `kind`: `"moment"` or `"ad"`.
- `status`: `"pending"`, `"approved"`, or `"rejected"`.
  - Every `"moment"` is created with `status: "approved"`.
  - Every `"ad"` is created with `status: "pending"` and is hidden from the public feed until an
    `admin` approves it.
- `authorDisplayName` and `authorRole`: never includes the author's email address.
- `placeId`: optional place id from the catalog, or `null`. `placeName` is the place's name when
  `placeId` is set, otherwise `null`.
- `photoUrl`: optional HTTPS URL (`https://...`, at most 500 characters), or `null`.
- `likeCount` and `commentCount`: non-negative integers.
- `likedByMe`: `true` if the authenticated caller has liked the post, otherwise `false`.
- `reviewedAt`: city-time ISO timestamp when an admin last approved or rejected the ad, or `null`.
- `rejectionReason`: trimmed string (1–500 characters) when rejected with a reason, otherwise `null`.

### 3.2 Comment object

```json
{
  "id": "cmt-9a8b7c6d",
  "postId": "post-7c1d2e3f",
  "authorId": "u-2b3c4d5e",
  "authorDisplayName": "Bình",
  "authorRole": "traveler",
  "content": "Ảnh đẹp quá, cuối tuần nhóm mình cũng định ghé!",
  "createdAt": "2026-12-23T19:05:00+07:00"
}
```

- `content`: trimmed string of 1 to 1000 characters.
- Never includes the author's email address.

## 4. Endpoints

### 4.1 `GET /v1/posts`

Lists posts ordered newest first (`createdAt` descending, ties broken by `id` ascending).

- Authentication is optional; an invalid token receives `401 unauthenticated`.
- Query parameters:
  - `kind`: `"moment"` or `"ad"` (optional).
  - `placeId`: place id matching `^[a-z0-9-]{1,64}$` (optional).
  - `mine`: `"true"` or `"false"` (optional, default `"false"`). When `"true"`, requires a valid
    session (`401 unauthenticated` otherwise) and returns only posts authored by the caller
    (all statuses unless `status` is also given).
  - `status`: `"pending"`, `"approved"`, or `"rejected"` (optional).
    - When `mine` is not `"true"`, `status` defaults to `"approved"`. Requesting `"pending"` or
      `"rejected"` without `mine=true` requires an `admin` session (`401 unauthenticated` if
      anonymous, `403 forbidden` if not `admin`).
  - `limit`: integer from `1` to `100` (optional, default `50`).
- Unknown or invalid query values return `400 validation`.
- Returns `200` with `{ "items": [Post] }`.

### 4.2 `POST /v1/posts`

Creates a post.

```json
{
  "kind": "moment",
  "content": "Cà phê sữa đá ở Quận 1 sáng nay tuyệt vời.",
  "placeId": "bao-tang-chung-tich-chien-tranh",
  "photoUrl": "https://example.com/moment.jpg"
}
```

- `kind`: optional `"moment"` or `"ad"`, defaults to `"moment"`.
- `content`: required string, trimmed, 1 to 2000 characters.
- `placeId`: optional string or `null`. When provided, must match the id pattern and exist in the
  catalog (incomplete places are allowed only for `admin`).
- `photoUrl`: optional HTTPS URL string (`https://...`, at most 500 characters) or `null`. An empty
  or whitespace-only string becomes `null`.
- No unknown fields.

Checks in this order:

1. `401 unauthenticated`: no valid session.
2. `400 validation`: invalid body or field.
3. `403 forbidden`: `kind` is `"ad"` and the caller's role is not `"business"`.
4. Place visibility (when `placeId` is non-null): `404 not-found` if unknown, `403 forbidden` if
   incomplete and caller is not `admin`.

Returns `201` with the created `Post` object.

### 4.3 `GET /v1/posts/{postId}`

- Authentication is optional; an invalid token receives `401 unauthenticated`.
- A post with `status: "approved"` is visible to anyone.
- A post with `status: "pending"` or `"rejected"` is visible only to its author or an `admin`;
  otherwise the server returns `404 not-found`.
- Returns `200` with the `Post` object.

### 4.4 `DELETE /v1/posts/{postId}`

- Requires a valid session (`401 unauthenticated`).
- Returns `404 not-found` if the post does not exist.
- Only the post's author or an `admin` may delete it (`403 forbidden` otherwise).
- Cascades deletion of likes and comments.
- Returns `204 No Content`.

### 4.5 `POST /v1/posts/{postId}/approve`

Approves a business advertisement so it appears in the public feed.

- Requires a valid session (`401 unauthenticated`) with role `"admin"` (`403 forbidden` otherwise).
- Returns `404 not-found` if the post does not exist.
- Returns `409 invalid-post-state` if the post's `kind` is not `"ad"`.
- Sets `status = "approved"`, `reviewedBy = caller.userId`, `reviewedAt = now`,
  `rejectionReason = null`.
- Returns `200` with the updated `Post` object.

### 4.6 `POST /v1/posts/{postId}/reject`

Rejects a business advertisement.

- Optional JSON body `{ "reason": "Nội dung chưa phù hợp." }` (`reason` is an optional string or
  `null`, trimmed, at most 500 characters; empty becomes `null`; no unknown fields).
- Requires a valid session (`401 unauthenticated`) with role `"admin"` (`403 forbidden` otherwise).
- Returns `404 not-found` if the post does not exist.
- Returns `409 invalid-post-state` if the post's `kind` is not `"ad"`.
- Sets `status = "rejected"`, `reviewedBy = caller.userId`, `reviewedAt = now`,
  `rejectionReason = reason`.
- Returns `200` with the updated `Post` object.

### 4.7 `PUT /v1/posts/{postId}/like` and `DELETE /v1/posts/{postId}/like`

- Require a valid session (`401 unauthenticated`).
- The post must exist and have `status: "approved"` (`404 not-found` otherwise).
- `PUT` idempotently adds the caller's like; `DELETE` idempotently removes it.
- Returns `200` with:

```json
{
  "postId": "post-7c1d2e3f",
  "likedByMe": true,
  "likeCount": 1
}
```

### 4.8 `GET /v1/posts/{postId}/comments`

- Authentication is optional; an invalid token receives `401 unauthenticated`.
- The post must exist and be visible to the caller (`status: "approved"`, or author / `admin`);
  otherwise returns `404 not-found`.
- Returns `200` with `{ "items": [Comment] }` ordered oldest first (`createdAt` ascending, ties
  broken by `id` ascending).

### 4.9 `POST /v1/posts/{postId}/comments`

- Requires a valid session (`401 unauthenticated`).
- The post must exist and have `status: "approved"` (`404 not-found` otherwise).
- Body: `{ "content": "..." }` — required trimmed string of 1 to 1000 characters, no unknown fields
  (`400 validation` otherwise).
- Returns `201` with the created `Comment` object.
