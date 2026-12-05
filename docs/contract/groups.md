# Groups and invite links: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 5 Dec 2026

This file is the specification of six endpoints. The tests in `apps/api/test/contract/` test the
server against it. If the code and this file disagree, the code is wrong. To change this file,
change it in its own commit that says why, in the same pull request as the matching test change.

| Endpoint                            | What it does                                            |
| ----------------------------------- | ------------------------------------------------------- |
| `POST /v1/groups`                   | makes a group. The caller is its owner and first member |
| `GET /v1/groups`                    | lists the groups of the caller                          |
| `GET /v1/groups/{groupId}`          | returns a group and its members                         |
| `PATCH /v1/groups/{groupId}`        | changes the name or the group total. Owner only         |
| `POST /v1/groups/{groupId}/invites` | makes an invite link                                    |
| `POST /v1/invites/{token}/accept`   | joins the group of the invite                           |

[`put-spending-cap.md`](put-spending-cap.md) specifies the seventh endpoint of groups: a member sets
their own spending cap.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md) and of [`auth.md`](auth.md) apply here too:
ids, money in whole dong, instants in city time, JSON bodies, problem details, and
`Cache-Control: no-store`. Every endpoint of this file needs a session. Without a valid session
token, the answer is `401 unauthenticated`.

An amount of money in a request is an integer from 0 to 1000000000 dong, or `null` for no amount.

## 2. Errors

These endpoints use the slugs of `get-places.md` and `auth.md`, and this new slug:

| Slug               | Status | Title            | When                                           |
| ------------------ | ------ | ---------------- | ---------------------------------------------- |
| `invite-not-found` | 404    | Invite not found | no invite has the token, or the invite expired |

For a caller outside a group, the group does not exist. The answer is `404 group-not-found`, with
the same body as for an id that no group has.

## 3. Resources

### Group

```json
{
  "id": "g-5b0f6f7e",
  "name": "Weekend in Saigon",
  "budgetVnd": 6000000,
  "ownerId": "u-1a2b3c4d",
  "members": [
    { "userId": "u-1a2b3c4d", "displayName": "Linh", "spendingCapVnd": null, "isOwner": true },
    { "userId": "u-7c1d2e3f", "displayName": "An", "spendingCapVnd": 1500000, "isOwner": false }
  ],
  "createdAt": "2026-12-05T14:00:00+07:00"
}
```

| Field       | Type          | Meaning                                                             |
| ----------- | ------------- | ------------------------------------------------------------------- |
| `id`        | string        | the id of the group                                                 |
| `name`      | string        | 1 to 60 characters                                                  |
| `budgetVnd` | integer, null | the total of the group for one trip, in dong. `null`: not set yet   |
| `ownerId`   | string        | the user id of the member who made the group                        |
| `members`   | Member[]      | every member, in the order in which they joined. The owner is first |
| `createdAt` | string        | the instant at which the group was made                             |

### Member

| Field            | Type          | Meaning                                                             |
| ---------------- | ------------- | ------------------------------------------------------------------- |
| `userId`         | string        | the user id of the member                                           |
| `displayName`    | string        | the name of the account of the member                               |
| `spendingCapVnd` | integer, null | the cap that the member set (`put-spending-cap.md`). `null`: no cap |
| `isOwner`        | boolean       | `true` for the owner only                                           |

A member never has an email address in a response. Only the account itself shows its email
(`GET /v1/me`).

### Invite

```json
{
  "token": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "groupId": "g-5b0f6f7e",
  "expiresAt": "2026-12-12T14:00:00+07:00"
}
```

| Field       | Type   | Meaning                                                         |
| ----------- | ------ | --------------------------------------------------------------- |
| `token`     | string | 43 random characters from `A-Z`, `a-z`, `0-9`, `-` and `_`      |
| `groupId`   | string | the group that the invite opens                                 |
| `expiresAt` | string | 7 days after the invite was made. From this instant, it is dead |

The web app puts the token in its own link, for example `/join/<token>`. Anyone with the link and an
account can join until the invite expires. The server stores only the SHA-256 of the token.

## 4. Endpoints

### 4.1 `POST /v1/groups`

```json
{ "name": "Weekend in Saigon", "budgetVnd": 6000000 }
```

| Field       | Rule                                                                                |
| ----------- | ----------------------------------------------------------------------------------- |
| `name`      | required string. Spaces at the start and the end go. Then it has 1 to 60 characters |
| `budgetVnd` | optional amount of money (section 1). If it is missing, the group has no total      |

- `201` with the Group. The caller is its owner and its only member.
- `400 validation`: a field breaks its rule, or the body has another field, such as `ownerId`.

### 4.2 `GET /v1/groups`

- `200` with `{ "items": [Group, …] }`: every group of which the caller is a member, the oldest
  first. A caller without a group gets `{ "items": [] }`.

### 4.3 `GET /v1/groups/{groupId}`

- `200` with the Group.
- `404 group-not-found`: no group has the id, or the caller is not a member of it.

### 4.4 `PATCH /v1/groups/{groupId}`

```json
{ "name": "Weekend in Saigon", "budgetVnd": 6500000 }
```

The body has `name`, `budgetVnd` or both, with the rules of section 4.1. `budgetVnd: null` removes
the total. A field that is missing keeps its value.

The checks are in this order:

1. `404 group-not-found`: no group has the id, or the caller is not a member of it.
2. `403 forbidden`: the caller is a member, but not the owner.
3. `400 validation`: the body is empty, a field breaks its rule, or the body has another field.

- `200` with the Group after the change.

### 4.5 `POST /v1/groups/{groupId}/invites`

The request has no body. Any member can make an invite.

- `201` with an Invite.
- `404 group-not-found`: no group has the id, or the caller is not a member of it.

### 4.6 `POST /v1/invites/{token}/accept`

The request has no body. The caller joins the group of the invite, without a cap.

- `200` with the Group. If the caller is already a member, nothing changes, and the answer is the
  same `200`.
- `404 invite-not-found`: no invite has the token, or the invite expired. A token of an invite does
  not open any other group.

### 4.7 Other methods

A method that this file does not list gets `405 method-not-allowed`, with an `Allow` header. For
example, `DELETE /v1/groups/{groupId}` gets `Allow: GET, HEAD, PATCH`.

## 5. Out of scope in version 1

Leaving a group, removing a member, and deleting a group or an invite are not in version 1. The
budget of a person who travels alone is part of the request to the agent (#14), not of a group.

## 6. Versions and changes

This is version 1. A change that breaks a client of version 1 needs a new path, `/v2`.

| Date       | Change              | Why                                      |
| ---------- | ------------------- | ---------------------------------------- |
| 5 Dec 2026 | first version (#11) | groups, the group total and invite links |
