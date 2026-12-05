# `PUT /v1/groups/{groupId}/members/{userId}/spending-cap`: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 5 Dec 2026

This file is the specification of one endpoint. The tests in `apps/api/test/contract/` test the
server against it. If the code and this file disagree, the code is wrong. To change this file,
change it in its own commit that says why, in the same pull request as the matching test change.

A spending cap is the most that one member wants to spend on a trip of the group, in dong. The
agent keeps the share of each member under the cap of that member. Rule P1 of the team: a member
sets only their own cap. Nobody else can set it, not even the owner of the group.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md) and of [`auth.md`](auth.md) apply here too:
ids, money in whole dong, JSON bodies, problem details, and `Cache-Control: no-store`.

## 2. Request

```http
PUT /v1/groups/g-5b0f6f7e/members/u-7c1d2e3f/spending-cap
Authorization: Bearer <token>
Content-Type: application/json

{ "spendingCapVnd": 1500000 }
```

| Part             | Rule                                                                        |
| ---------------- | --------------------------------------------------------------------------- |
| `groupId`        | the id of a group                                                           |
| `userId`         | the id of the caller. Any other id gets 403                                 |
| `spendingCapVnd` | required. An integer from 0 to 1000000000, or `null`, which removes the cap |

The body holds only `spendingCapVnd`. Any other field is an error.

## 3. Order of checks

The server makes these checks in this order. The first check that fails gives the response.

1. The request has a valid session token, else `401 unauthenticated`.
2. The caller is a member of the group, else `404 group-not-found`. For a caller outside the group,
   the group does not exist. The body is the same as for an id that no group has.
3. `userId` is the id of the caller, else `403 forbidden`. This applies to the owner too, and to an
   id of another member or of nobody.
4. The body follows section 2, else `400 validation`, with one item for each wrong field.

## 4. Response

`200` with the member, as `GET /v1/groups/{groupId}` shows it (`groups.md`, section 3):

```json
{
  "userId": "u-7c1d2e3f",
  "displayName": "An",
  "spendingCapVnd": 1500000,
  "isOwner": false
}
```

The cap changes at once. A second PUT with the same body gives the same response.

## 5. Errors

| Status | Slug                 | When                                                     |
| ------ | -------------------- | -------------------------------------------------------- |
| 400    | `validation`         | the body breaks section 2                                |
| 401    | `unauthenticated`    | the session token is missing, is not valid, or expired   |
| 403    | `forbidden`          | `userId` is not the id of the caller                     |
| 404    | `group-not-found`    | no group has the id, or the caller is not a member of it |
| 405    | `method-not-allowed` | any method other than `PUT`. The header is `Allow: PUT`  |

## 6. A saved plan and a new cap

The product owners did not decide this yet. Until they answer, the team uses this rule:

- A new cap never changes a saved plan. The numbers of a saved plan stay as they were at Save.
- The next run of the agent and the next Save of the group use the new cap.
- If the share of a member in a saved plan is above the new cap of that member, the plan screen
  shows a warning on that plan (#14). The plan stays saved.

If the product owners decide another rule, this section changes in its own commit, with a quote of
their answer.

## 7. Versions and changes

This is version 1. A change that breaks a client of version 1 needs a new path, `/v2`.

| Date       | Change              | Why                                 |
| ---------- | ------------------- | ----------------------------------- |
| 5 Dec 2026 | first version (#11) | the spending cap of each member, P1 |
