# `GET /v1/places`: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · revised on 5 Dec 2026

This file is the specification of one endpoint. The tests in `apps/api/test/contract/` check the
server against it. If the code and this file disagree, the code is wrong. If this file is wrong,
change it in its own commit that says why, in the same pull request as the matching test change.

`GET /v1/places` lists the places of the shared class dataset in `data/`, with filters, one page at
a time. The product owners publish that dataset: 150 places of Ho Chi Minh City, checked on 24 Nov 2026. The search page and manual mode use it. The agent does not call it over HTTP: its
`search_places` tool reads the same data inside the backend.

## 1. Conventions

- The endpoint lives under `/v1`. Responses are JSON in UTF-8.
- Money is an integer number of dong, in a field whose name ends in `Vnd`.
- An id is an opaque string of 1 to 64 characters from `a-z`, `0-9` and `-`. A client never builds
  or parses an id.
- City time is Asia/Ho_Chi_Minh, which is UTC+7 all year, with no daylight saving time. A clock
  time such as `"07:30"` is city time.
- A date is `YYYY-MM-DD`. An instant is an RFC 3339 date-time with an offset, for example
  `2026-11-28T14:00:00+07:00` or `2026-11-28T07:00:00Z`.
- Query parameter names are case-sensitive. A `+` in a query value must be sent as `%2B`, because
  a plain `+` in a query string means a space.
- A client ignores response fields that it does not know.

## 2. Errors

Every response under `/v1` with a 4xx or 5xx status is a problem details object (RFC 9457), with
`Content-Type: application/problem+json` and `Cache-Control: no-store`. This includes a request for
a `/v1` path that does not exist.

```http
HTTP/1.1 400 Bad Request
Content-Type: application/problem+json
Cache-Control: no-store

{
  "type": "https://ai-travel-planner.example/problems/validation",
  "title": "Invalid request",
  "status": 400,
  "detail": "2 query parameters are invalid.",
  "errors": [
    { "parameter": "distrct", "detail": "is not a parameter of this endpoint" },
    { "parameter": "limit", "detail": "must be an integer from 1 to 50" }
  ]
}
```

| Member   | Rule                                                                                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`   | `https://ai-travel-planner.example/problems/` followed by a slug from the table below. No other value. The URI is a name, not a link: a client does not fetch it                                               |
| `title`  | the title from the table below. It is always the same for one slug                                                                                                                                             |
| `status` | a number, equal to the HTTP status of the response                                                                                                                                                             |
| `detail` | one English sentence about this occurrence. Never a stack trace, a file path, a token, or a database message                                                                                                   |
| `errors` | only on `validation`, with at least one entry. One entry for each parameter that breaks a rule, in the order the parameters first appear in the URL. Each entry is `{ "parameter": <name>, "detail": <rule> }` |

| Slug                 | Status | Title              | When                                                                                                                                                                    | What the client does                                            |
| -------------------- | ------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `validation`         | 400    | Invalid request    | a query parameter is unknown, repeated, empty, or breaks a rule of section 4.3                                                                                          | fix the request. The same request gives the same error again    |
| `invalid-cursor`     | 400    | Invalid cursor     | `cursor` cannot be read, was changed, is more than 24 hours old, or came with other filters than its first page (section 4.6)                                           | drop the cursor and load the first page again                   |
| `unauthenticated`    | 401    | Sign-in required   | the `Authorization` header is present but not valid, or a parameter that needs a signed-in caller comes without the header. The response has `WWW-Authenticate: Bearer` | sign in, then send the request again                            |
| `forbidden`          | 403    | Not allowed        | a `status` other than `checked` from a caller who is not an admin                                                                                                       | do not send it again                                            |
| `group-not-found`    | 404    | Group not found    | `groupId` names a group that does not exist, or a group that the caller is not a member of                                                                              | remove the group from the screen                                |
| `not-found`          | 404    | Not found          | no such path under `/v1`                                                                                                                                                | do not send it again                                            |
| `method-not-allowed` | 405    | Method not allowed | a method other than `GET` or `HEAD` on `/v1/places`. The response has `Allow: GET, HEAD`                                                                                | use `GET`                                                       |
| `internal`           | 500    | Internal error     | anything else. `detail` is always `Something went wrong on our side. Try again later.`                                                                                  | send it again later, at most 3 times, and wait longer each time |

Clients decide what to do from `type`, never from `title` or `detail`.

## 3. Resources

### Place

```json
{
  "id": "p099",
  "name": "Phố ẩm thực Vĩnh Khánh",
  "nameEn": "Vinh Khanh Food Street",
  "type": "street_food",
  "typeName": "Ăn vặt & quán bình dân",
  "district": "quan-4",
  "districtName": "Quận 4",
  "address": "Đường Vĩnh Khánh, Phường 8 và Phường 10, Quận 4 (nay phường Khánh Hội), TP.HCM",
  "location": { "lat": 10.761715, "lng": 106.702137, "precision": "poi" },
  "description": "Con phố ốc và hải sản dài khoảng 1 km ở Quận 4…",
  "setting": "outdoor",
  "priceLevel": 2,
  "ticketPriceVnd": 0,
  "typicalDurationMin": 120,
  "openingHours": {
    "mon": [{ "open": "14:00", "close": "02:00" }],
    "tue": [{ "open": "14:00", "close": "02:00" }],
    "wed": [{ "open": "14:00", "close": "02:00" }],
    "thu": [{ "open": "14:00", "close": "02:00" }],
    "fri": [{ "open": "14:00", "close": "02:00" }],
    "sat": [{ "open": "14:00", "close": "02:00" }],
    "sun": [{ "open": "14:00", "close": "02:00" }]
  },
  "openingHoursNote": "Phố không có giờ chính thức…",
  "interests": ["street_food", "food", "nightlife", "local_life"],
  "status": "checked",
  "photo": {
    "url": "https://thumb.wikimedia.org/wikipedia/commons/thumb/0/00/Example.jpg/960px-Example.jpg",
    "credit": "Example Author, CC BY-SA 4.0",
    "pageUrl": "https://commons.wikimedia.org/wiki/File:Example.jpg",
    "illustration": true
  },
  "sources": [
    {
      "url": "https://vnexpress.net/pho-oc-dem-vinh-khanh-tap-nap-khach-5004873.html",
      "covers": ["hours", "prices", "address", "status"]
    }
  ],
  "checkedOn": "2026-11-24",
  "me": { "wantToGo": true, "visited": false },
  "group": { "memberCount": 4, "wantToGoCount": 3, "visitedCount": 1 }
}
```

The example is place `p099` of the dataset. Its description and its note are cut short, and two of
its three sources are left out. The `me` and `group` blocks are an example.

| Field                         | Type           | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                          | string         | an id (section 1). Unique. Never used again for another place. The dataset uses `p001` to `p150`                                                                                                                                                                                                                                                                                                                                                             |
| `name`                        | string         | 1 to 120 characters: the Vietnamese name, with accents                                                                                                                                                                                                                                                                                                                                                                                                       |
| `nameEn`                      | string or null | 1 to 120 characters: the English name. For a place with no English name, the value is `null`                                                                                                                                                                                                                                                                                                                                                                 |
| `type`                        | string         | one value of the type list below                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `typeName`                    | string         | the Vietnamese name of the type, from the type list below                                                                                                                                                                                                                                                                                                                                                                                                    |
| `district`                    | string         | one value of the district list below                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `districtName`                | string         | the district as the dataset writes it, from the district list below                                                                                                                                                                                                                                                                                                                                                                                          |
| `address`                     | string         | 1 to 200 characters                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `location`                    | object         | `lat` from 10.3 to 11.2 and `lng` from 106.3 to 107.1, as numbers in degrees (WGS 84). `precision` tells how exact the point is: `poi` is the building or its entrance, `street` is the street only                                                                                                                                                                                                                                                          |
| `description`                 | string         | 1 to 500 characters: one or two Vietnamese sentences that a client can show                                                                                                                                                                                                                                                                                                                                                                                  |
| `setting`                     | string         | `indoor` or `outdoor`. The schedule validator uses it for the rain rule                                                                                                                                                                                                                                                                                                                                                                                      |
| `priceLevel`                  | integer        | 1 to 4: what one person usually spends there, entry included. 1 is under 50,000 VND, 2 is 50,000 to 149,999 VND, 3 is 150,000 to 399,999 VND, 4 is 400,000 VND or more                                                                                                                                                                                                                                                                                       |
| `ticketPriceVnd`              | integer        | 0 or more. The adult entry ticket. 0 means that entry is free. The ticket is also an item of the menu of the place. The cost of a visit is the sum of the menu items that the user picks, so a client never adds `ticketPriceVnd` to it. This endpoint does not return the menu                                                                                                                                                                              |
| `typicalDurationMin`          | integer        | 1 to 1440: the minutes that a visit usually takes                                                                                                                                                                                                                                                                                                                                                                                                            |
| `openingHours`                | object or null | the seven keys `mon` to `sun`. Each key holds 0 to 4 intervals in time order that do not overlap. `[]` means closed all day. If the hours are unknown, the value is `null` and `status` is `incomplete`                                                                                                                                                                                                                                                      |
| `openingHours.<day>[i].open`  | string         | `HH:MM` from `00:00` to `23:59`. The place is open from this minute                                                                                                                                                                                                                                                                                                                                                                                          |
| `openingHours.<day>[i].close` | string         | `HH:MM` from `00:00` to `24:00`. The place is closed from this minute. If `close` is not later than `open`, the interval ends on the next day: `fri` `17:00` to `01:00` ends on Saturday at 01:00. The dataset writes a close time after midnight as a time after 24:00, such as `26:00`. The server writes it as the time on the next day, `02:00`                                                                                                          |
| `openingHoursNote`            | string or null | 1 to 500 characters in Vietnamese: exceptions to the hours, such as holidays or the time of the last ticket. The `openAt` filter does not read it (section 4.5)                                                                                                                                                                                                                                                                                              |
| `interests`                   | array          | different values of the interest list below, in the order of the dataset                                                                                                                                                                                                                                                                                                                                                                                     |
| `status`                      | string         | `checked`: the place has opening hours and at least one menu item, so it can be a stop in a schedule. `incomplete`: hours or menu are missing, so it can never be a stop                                                                                                                                                                                                                                                                                     |
| `photo`                       | object or null | `url` is an absolute `https` URL. `credit` names the author and the licence. `pageUrl` is the `https` page of the photo, with the full licence. The client shows `credit` next to the photo, as a link to `pageUrl`. `illustration` is `false` when the photo shows this place. It is `true` when the photo shows another place of the same type, because no photo of this place has an open licence. The client must then say so. `null`: there is no photo |
| `sources`                     | array          | 1 or more objects. `url` is the absolute URL of a page that the product owners read. `covers` lists 1 or more different values from `hours`, `prices`, `menu`, `address` and `status`: what that page gave                                                                                                                                                                                                                                                   |
| `checkedOn`                   | string         | a date: the last check of the hours and prices by a person. `2026-11-24` for the current dataset                                                                                                                                                                                                                                                                                                                                                             |
| `me`                          | object         | if the caller is signed in, this block is present, else it is absent. `wantToGo`: the place is on the caller's want-to-go list. `visited`: the caller has a check-in at the place                                                                                                                                                                                                                                                                            |
| `group`                       | object         | if the request has `groupId`, this block is present, else it is absent. `memberCount` is the number of members, the caller included. `wantToGoCount` and `visitedCount` count members, from 0 to `memberCount`. It never names a member                                                                                                                                                                                                                      |

The type list holds the 12 categories of the dataset:

| `type`           | `typeName`                  |
| ---------------- | --------------------------- |
| `museum`         | Bảo tàng                    |
| `landmark`       | Địa danh & công trình       |
| `religious_site` | Chùa, nhà thờ, đền          |
| `park_nature`    | Công viên & thiên nhiên     |
| `entertainment`  | Vui chơi giải trí           |
| `art_culture`    | Nghệ thuật, workshop & show |
| `shopping_mall`  | Trung tâm thương mại        |
| `market`         | Chợ                         |
| `street_food`    | Ăn vặt & quán bình dân      |
| `restaurant`     | Nhà hàng                    |
| `cafe`           | Cà phê & trà                |
| `nightlife`      | Bar & về đêm                |

The district list holds the 20 districts of the dataset. The dataset uses the district names from
before 1 July 2025, because people and the sources still use them. It keeps three parts of today's
Thủ Đức apart: the old Thủ Đức district, and the old districts 2 and 9. A slug is the name in lower
case and with no accents. In a slug, `đ` is `d`, and each run of other characters is one `-`.

| `district`       | `districtName`   |
| ---------------- | ---------------- |
| `quan-1`         | Quận 1           |
| `quan-3`         | Quận 3           |
| `quan-4`         | Quận 4           |
| `quan-5`         | Quận 5           |
| `quan-6`         | Quận 6           |
| `quan-7`         | Quận 7           |
| `quan-8`         | Quận 8           |
| `quan-10`        | Quận 10          |
| `quan-11`        | Quận 11          |
| `binh-tan`       | Bình Tân         |
| `binh-thanh`     | Bình Thạnh       |
| `can-gio`        | Cần Giờ          |
| `cu-chi`         | Củ Chi           |
| `go-vap`         | Gò Vấp           |
| `phu-nhuan`      | Phú Nhuận        |
| `tan-binh`       | Tân Bình         |
| `tan-phu`        | Tân Phú          |
| `thu-duc`        | Thủ Đức          |
| `thu-duc-quan-2` | Thủ Đức (Quận 2) |
| `thu-duc-quan-9` | Thủ Đức (Quận 9) |

The interest list holds 17 values:

```text
history  culture  art  architecture  religion  nature  photography  food  street_food
cafe  nightlife  shopping  entertainment  local_life  family  music  view
```

## 4. Endpoints

### 4.1 Who may call it

Everyone, signed in or not. The response depends on who calls.

| Caller                                | Sends                           | Can use                                                                                      | Response has        |
| ------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------- | ------------------- |
| Anonymous                             | no `Authorization` header       | every parameter except `excludeVisited=true`, `groupId`, and a `status` other than `checked` | no `me` block       |
| Member, role `traveler` or `business` | `Authorization: Bearer <token>` | every parameter except a `status` other than `checked`                                       | `me` for the caller |
| Admin, role `admin`                   | `Authorization: Bearer <token>` | every parameter                                                                              | `me` for the caller |

The token is the session token that sign-in returns. Sign-in is not part of this contract.

Ownership rules:

1. No user owns a place. The places are the class dataset, and they are read-only through this
   endpoint.
2. The `me` block, and `excludeVisited` without `groupId`, use only the caller's own check-ins and
   want-to-go list. No parameter names another user. So a caller can never read another user's data
   here, and another user's check-ins never change the caller's response.
3. Only a member of a group can use its `groupId`. For anyone else, the group does not exist: the
   answer is `404 group-not-found`, with the same body as for an id that no group has. This rule is
   the same for admins.
4. The `group` block holds counts only. It never holds the names, ids or email addresses of members.
5. A signed-in response holds the caller's own data, so it carries `Cache-Control: private, no-store`.
   An anonymous response is the same for everyone, so it carries `Cache-Control: public, max-age=60`.
   Every `200` response carries `Vary: Authorization, Cookie`.
6. A business account sees the same list as a traveler. Promotional posts never change which places
   are listed, or their order.

### 4.2 Request

```http
GET /v1/places?type=street_food,cafe&district=quan-1,quan-3&openAt=2026-11-28T14:00:00%2B07:00&limit=20 HTTP/1.1
Authorization: Bearer 3f6c9a0e5b7d41e2
```

The `Authorization` header is optional (section 4.1). The request has no body.

### 4.3 Query parameters

All parameters are optional.

| Parameter        | Value                                                                  | Default        |
| ---------------- | ---------------------------------------------------------------------- | -------------- |
| `type`           | a comma-separated list of different values from the type list          | every type     |
| `district`       | a comma-separated list of different values from the district list      | every district |
| `priceLevel`     | a comma-separated list of different integers from 1 to 4               | every level    |
| `q`              | text of 1 to 100 characters, after the spaces at both ends are removed | no text filter |
| `openAt`         | `now`, or an instant (section 1)                                       | no time filter |
| `excludeVisited` | `true` or `false`                                                      | `false`        |
| `groupId`        | an id (section 1)                                                      | no group       |
| `status`         | `checked`, `incomplete` or `all`                                       | `checked`      |
| `limit`          | an integer from 1 to 50, in digits, with no leading zero               | `20`           |
| `cursor`         | a `nextCursor` value from this endpoint, 1 to 1024 characters          | the first page |

A filter that the server cannot read is an error. The server never ignores it:

- A parameter that is not in the table is `400 validation`, for example `distrct=quan-1`. A
  misspelled filter must not return the unfiltered list, because the user then trusts a list that is
  not filtered.
- A parameter that appears twice is `400 validation`. Send one parameter with a list, such as
  `type=street_food,cafe`.
- An empty value, such as `type=` or `type=street_food,,cafe`, is `400 validation`.
- A value outside the rules is `400 validation`. A `limit` of `51` is an error, not 50. A district
  that is not in the list is an error, not an empty page.
- An `openAt` without an offset is `400 validation`, because the server cannot know its time zone.

Different parameters combine with AND. If a place has one of the values of a list, the list matches
the place.

### 4.4 Order of checks

The server makes these checks in this order. It stops at the first check that fails.

1. The path exists, else `404 not-found`. The method is `GET` or `HEAD`, else
   `405 method-not-allowed`.
2. If an `Authorization` header is present, it is `Bearer <token>` with a token that is known and
   not expired, else `401 unauthenticated`. A bad token is always an error, even in a request that
   needs no signed-in caller.
3. Every query parameter follows section 4.3, else `400 validation`, which lists every parameter
   that breaks a rule.
4. An anonymous caller does not send `excludeVisited=true`, `groupId`, or a `status` other than
   `checked`, else `401 unauthenticated`.
5. A caller who is not an admin does not send a `status` other than `checked`, else `403 forbidden`.
6. The caller is a member of the group in `groupId`, else `404 group-not-found`.
7. The `cursor` is valid (section 4.6), else `400 invalid-cursor`.
8. The answer is `200` with one page.

A `HEAD` request gets the same status and headers as a `GET` request, with no body.

### 4.5 How each filter matches

- `type`, `district`, `priceLevel`: the place has one of the listed values.
- `q`: the place's `name` or `nameEn` contains the text. Case and Vietnamese accents do not matter,
  `đ` counts as `d`, and a run of spaces counts as one space. `pho` finds `Phở Hòa` and
  `PHỐ ĐI BỘ`.
- `openAt`: the place is open at that instant in city time, by its weekday hours. An overnight
  interval from the day before counts: with `fri` `17:00` to `01:00`, the place is open on Saturday
  at 00:30. In this version the hours do not change on public holidays, and the server does not
  read `openingHoursNote`. The agent checks holidays through `get_weather`. A place whose
  `openingHours` is `null` never matches.
- `openAt=now`: the server's clock at the time of the first page of the walk (section 4.6).
- `excludeVisited=true`: leaves out every place where the caller has a check-in. With `groupId`, it
  leaves out every place where any member of the group has a check-in.
- `status`: `checked` lists checked places only. `incomplete` lists incomplete places only. `all`
  lists both.

### 4.6 Response and paging

`200` with `Content-Type: application/json`:

```json
{
  "items": [{ "id": "p099", "name": "Phố ẩm thực Vĩnh Khánh", "…": "…" }],
  "nextCursor": "eyJ2IjoxLCJmIjoiNGQ2YTM5In0.Vq3k2YbH0m8sXcP1"
}
```

- `items` holds Places (section 3), from 0 to `limit` of them. An empty `items` with a `null`
  `nextCursor` means that no place matches.
- The order is by `name`, with case and accents removed as for `q`, then by `id`. Both are compared
  code point by code point. The order is the same on every page.
- If more places come after this page, `nextCursor` is a cursor. If no more places come,
  `nextCursor` is `null`. A client never gets a cursor that leads to an empty page.
- A walk is the first page and every page that follows it through `nextCursor`.
- A cursor is opaque and signed by the server. The client sends it back unchanged, with the same
  filters as the first page: the same `type`, `district`, `priceLevel`, `q`, `openAt`,
  `excludeVisited`, `groupId` and `status`. A parameter that is left out counts as its default, so
  `status=checked` and no `status` are the same filter. The order of values in a list does not
  matter. `q` is compared after the spaces at both ends are removed, with case and accents ignored.
  `limit` can change from page to page.
- A cursor is valid for 24 hours after the first page of its walk. After that, it is
  `invalid-cursor`, and the client starts again from the first page.
- With `openAt=now`, every page of one walk uses the instant of the first page. So a place does not
  drop out in the middle of a walk because it closed while the user scrolled.
- Pages do not move. A place that exists and does not change during the walk appears exactly once.
  A place that is added, changed or removed during the walk appears at most once. `excludeVisited`
  is applied again on each page, so a place where someone checks in during the walk can drop out of
  later pages.
- There is no total count.

The response headers `Cache-Control` and `Vary` follow section 4.1, rule 5.

### 4.7 Example

```http
GET /v1/places?q=vinh%20khanh&openAt=2026-11-29T01:30:00%2B07:00 HTTP/1.1
```

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Cache-Control: public, max-age=60
Vary: Authorization, Cookie

{
  "items": [
    {
      "id": "p099",
      "name": "Phố ẩm thực Vĩnh Khánh",
      "type": "street_food",
      "…": "…",
      "status": "checked"
    }
  ],
  "nextCursor": null
}
```

29 Nov 2026 is a Sunday. At 01:30 the street is still open from its Saturday interval, which ends
at 02:00. The caller is anonymous, so the place has no `me` block.

### 4.8 `GET /v1/places/{placeId}`

Returns one place by its `id`, together with its menu items.

- `200` with the Place object (section 3), plus `menu`: an array of menu items in dataset order.
  Each item has `itemId` (string), `name` (string), `kind` (`ticket`, `food`, `drink` or
  `service`), and `priceVnd` (integer, 0 or more).
- If the `Authorization` header is present and not valid, `401 unauthenticated`.
- If the place has `status` `incomplete` and the caller is not an `admin`, `403 forbidden`.
- If no place has `placeId`, `404 not-found`.
- Any method other than `GET` or `HEAD` gets `405 method-not-allowed` with `Allow: GET, HEAD`.
- Response headers `Cache-Control` and `Vary` follow section 4.1, rule 5.

## 5. Versions and changes

- Within `/v1`, only additive changes are made: a new optional query parameter, a new response
  field, a new value in the type list or the district list, or a new problem type. A client shows an
  unknown `type` or `district` value as plain text.
- Any other change is a new version, `/v2`. Examples: a field is renamed or removed, a type or a
  unit changes, `setting` gets a new value, a rule gets stricter, a status code or a slug changes,
  the default `limit` or the order changes. `/v1` keeps working for at least 30 days after `/v2`
  ships. During that time, its responses carry the `Deprecation` header (RFC 9745) and the `Sunset`
  header (RFC 8594).
- The data changes without a new version. The product owners can publish a new dataset, and places
  can be added, changed or removed. An id is never used again for another place. A removed place is
  no longer listed.
- The lists of section 3 hold the values of the class dataset. A new value in a new dataset is an
  additive change. It goes into this file first, in its own commit, and then the server loads that
  dataset. A value that a new dataset no longer uses stays in its list. A request with that value
  then gets an empty page, not an error.
- A pull request that changes this file also changes the contract tests, and says why. A contract
  test does not change without a change to this file, or a reason in the pull request.

### 5.1 Changes

| Date        | Change                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 24 Nov 2026 | Version 1, for PA#2. The server read a fictional sample of places                                                                                                                                                                                                                                                                                                    |
| 5 Dec 2026  | The server reads the shared dataset in `data/`. The type list has the 12 values of the dataset, not 9. The district list has its 20 values, not 22. `source` is now `sources` and `checkedOn`. New fields: `nameEn`, `typeName`, `districtName`, `location.precision`, `description`, `typicalDurationMin`, `openingHoursNote`, `interests`. `q` also reads `nameEn` |
| 8 Dec 2026  | Add `GET /v1/places/{placeId}` returning a Place and its `menu` items for the detail page (#15)                                                                                                                                                                                                                                                                      |
| 28 Dec 2026 | Require `Vary: Authorization, Cookie` on `200` responses so cookie-authenticated browser sessions never reuse an anonymous cached response (#135)                                                                                                                                                                                                                    |

The rules above make the new lists and `sources` breaking changes, which need `/v2`. They stay in
`/v1` because no client used `/v1` before 5 Dec 2026: no web app and no deployment existed. The
PA#2 version of this section also said that the lists follow the dataset. From 5 Dec 2026, the
rules above hold for every change.
