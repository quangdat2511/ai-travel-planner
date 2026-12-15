# Accounts and sessions: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 5 Dec 2026

This file is the specification of the endpoints below. The tests in `apps/api/test/contract/` test the
server against it. If the code and this file disagree, the code is wrong. To change this file,
change it in its own commit that says why, in the same pull request as the matching test change.

| Endpoint                        | What it does                            |
| ------------------------------- | --------------------------------------- |
| `POST /v1/auth/sign-up`         | makes an account, and signs in to it    |
| `POST /v1/auth/sign-in`         | signs in to an account                  |
| `POST /v1/auth/sign-out`        | ends the session of the token           |
| `GET /v1/me`                    | returns the account of the caller       |
| `PUT /v1/me/interests`          | replaces the interests of the caller    |
| `PUT /v1/me/display-name`       | updates the display name of the caller  |
| `POST /v1/auth/forgot-password` | requests a password reset email         |
| `POST /v1/auth/reset-password`  | sets a new password using a reset token |
| `POST /v1/auth/change-password` | changes the signed-in caller's password |

Authenticated endpoints and agent tools take the user id from the session. The reset endpoint
identifies the account through a reset token delivered to its email address. No endpoint takes a
user id from the client.

## 1. Conventions

Section 1 of [`get-places.md`](get-places.md) applies here too. These rules are added:

- A request body is a JSON object, sent with `Content-Type: application/json`. It is 10 KB at most.
- A request body holds only the fields of this file. Any other field is an error.
- An instant in a response is city time with the offset `+07:00` and no fraction of a second, for
  example `2026-12-12T14:00:00+07:00`.
- Every response of these endpoints has `Cache-Control: no-store`.

## 2. Errors

Every error is a problem details object, as section 2 of `get-places.md` tells. These endpoints use
the slugs below, and also `not-found`, `method-not-allowed` and `internal` of `get-places.md`.

| Slug                            | Status | Title                         | When                                                    |
| ------------------------------- | ------ | ----------------------------- | ------------------------------------------------------- |
| `validation`                    | 400    | Invalid request               | the body is not a JSON object, or a field breaks a rule |
| `unauthenticated`               | 401    | Sign-in required              | the request has no valid session token                  |
| `invalid-credentials`           | 401    | Wrong email or password       | no account has the email, or the password is wrong      |
| `email-taken`                   | 409    | Email already used            | another account has the email, whatever the letter case |
| `invalid-reset-token`           | 400    | Invalid reset link            | the reset token is unknown, expired, replaced or used   |
| `invalid-current-password`      | 401    | Wrong current password        | the current password does not match                     |
| `password-recovery-unavailable` | 503    | Password recovery unavailable | email delivery is not configured                        |

For `validation`, `errors` lists one item for each wrong field:
`{ "parameter": "<field>", "detail": "<text>" }`. The field is a name of the body, for example
`email` or `interests[2]`. For a body that is not a JSON object, the field is `body`.

A 401 response has the header `WWW-Authenticate: Bearer`. The detail of an error never holds a
password, a token or a password hash.

## 3. Resources

### Account

```json
{
  "id": "5b0f6f7e-2a8c-4b7e-9a51-3c2d1e0f9a8b",
  "email": "an@example.com",
  "displayName": "An",
  "role": "traveler",
  "interests": ["history", "street_food"],
  "createdAt": "2026-12-05T14:00:00+07:00"
}
```

| Field         | Type     | Meaning                                                                 |
| ------------- | -------- | ----------------------------------------------------------------------- |
| `id`          | string   | the id of the account, as section 1 of `get-places.md` tells            |
| `email`       | string   | the email in lowercase, without spaces at the start or at the end       |
| `displayName` | string   | the name that the other members of a group see. 1 to 60 characters      |
| `role`        | string   | `traveler`, `business` or `admin`. Sign-up always makes a `traveler`    |
| `interests`   | string[] | values from the list of section 4.5, without duplicates. At first, none |
| `createdAt`   | string   | the instant of the sign-up                                              |

The account never holds the password or its hash. Only the seed script of the team gives the roles
`business` and `admin`.

The name and the email are account data. The agent never sends them to a model. For a member, the
agent sends only the interests and the visited places, as the brief tells.

### Session

```json
{
  "token": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "expiresAt": "2026-12-12T14:00:00+07:00",
  "account": {
    "id": "5b0f6f7e-2a8c-4b7e-9a51-3c2d1e0f9a8b",
    "email": "an@example.com",
    "displayName": "An",
    "role": "traveler",
    "interests": [],
    "createdAt": "2026-12-05T14:00:00+07:00"
  }
}
```

| Field       | Type    | Meaning                                                         |
| ----------- | ------- | --------------------------------------------------------------- |
| `token`     | string  | 43 random characters from `A-Z`, `a-z`, `0-9`, `-` and `_`      |
| `expiresAt` | string  | 7 days after the sign-in. From this instant, the token gets 401 |
| `account`   | Account | the account of the session                                      |

The client sends the token in the header `Authorization: Bearer <token>`. The server stores only
the SHA-256 of the token. A token is a secret: the client never puts it in a URL or in a log.

## 4. Endpoints

### 4.1 `POST /v1/auth/sign-up`

```json
{ "email": "an@example.com", "password": "correct horse battery", "displayName": "An" }
```

| Field         | Rule                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `email`       | required string. Spaces at the start and the end go, and letters become lowercase. Then it is an email address of 254 characters at most |
| `password`    | required string of 8 to 128 characters. The server keeps it as it is, with its spaces                                                    |
| `displayName` | required Unicode string without NUL characters. Spaces at the start and end go. It then has 1 to 60 Unicode code points                  |

- `201` with a Session. The account is new, and the session is its first.
- `400 validation`: a field breaks its rule, or the body has another field, such as `role`.
- `409 email-taken`: another account has the same email.

### 4.2 `POST /v1/auth/sign-in`

```json
{ "email": "an@example.com", "password": "correct horse battery" }
```

Both fields are required strings. The server changes `email` as in section 4.1.

- `200` with a new Session. Each sign-in makes a new session. The earlier sessions keep working.
- `400 validation`: a field is missing or is not a string, or the body has another field.
- `401 invalid-credentials`: no account has the email, or the password is wrong. The response is
  the same in both cases. So a caller cannot learn which emails have an account.

### 4.3 `POST /v1/auth/sign-out`

The request has the header `Authorization: Bearer <token>` and no body.

- `204` with no body. From then on, the token gets 401. The other sessions of the account keep
  working.
- `401 unauthenticated`: the token is missing, is not valid, or is expired.

### 4.4 `GET /v1/me`

- `200` with the Account of the caller.
- `401 unauthenticated`: the token is missing, is not valid, or is expired.

### 4.5 `PUT /v1/me/interests`

```json
{ "interests": ["history", "street_food"] }
```

`interests` is a required array of values from the list below, without duplicates. An empty array
removes every interest. The list is the interest list of `data/README.md` and of `get-places.md`.

```text
history, culture, art, architecture, religion, nature, photography, food, street_food, cafe,
nightlife, shopping, entertainment, local_life, family, music, view
```

- `200` with the Account. Its `interests` are those of the request, in the same order.
- `400 validation`: one item for each wrong value, for example `interests[2]`.
- `401 unauthenticated`: the token is missing, is not valid, or is expired.

### 4.6 `POST /v1/auth/forgot-password`

The body has one field, `email`, with the same rules as sign-up. No session is required.

- `202` with an empty body for a valid request when email delivery is configured. The status and
  body are the same for any email, including during the cooldown or after a delivery failure.
- `400 validation` when the body or email is invalid.
- `503 password-recovery-unavailable` when email delivery is disabled, regardless of the address.

For a registered address, the server attempts to email a link with a token. The server stores only
the SHA-256 of the 32 random token bytes encoded as a 43-character base64url string. The token
expires 30 minutes after issue. An account can receive one token per five minutes. A newly issued
token replaces any previous one. The browser link carries the token in its URL fragment and sends
it to the reset endpoint in the JSON body.

### 4.7 `POST /v1/auth/reset-password`

The body has two required strings, `token` and `newPassword`. The password follows the sign-up
rules. No session is required.

- `204` when the token is accepted. The server replaces the password, consumes the token and
  revokes all sessions for that account. The user can then sign in with the new password.
- `400 validation` when the body, password or token format is invalid.
- `400 invalid-reset-token` for a well-formed token that cannot be used. Only one request can
  successfully use the same token.

### 4.8 `POST /v1/auth/change-password`

Requires a valid session. The body has two required strings, `currentPassword` and
`newPassword`. The new password follows the sign-up rules.

- `204` when the current password matches. The server replaces the password, invalidates any
  pending reset link, revokes all sessions for that account and clears the caller's session cookies.
- `400 validation` when the body or password fields are invalid.
- `401 unauthenticated` when the session is missing, invalid or expired.
- `401 invalid-current-password` when verification fails or another request already changed the
  password after verification started.

### 4.9 `PUT /v1/me/display-name`

```json
{ "displayName": "Nguyễn An" }
```

Requires a valid session. The body has one field, `displayName`, with the same rules as sign-up.
Different accounts may use the same display name.

- `200` with the updated Account. The server updates only its `displayName`. Existing sessions
  remain valid, and account and group reads return the new name.
- `400 validation` when the body or display name is invalid.
- `401 unauthenticated` when the session is missing, invalid or expired. The server checks the
  session before validating the body.

### 4.10 Other methods

A method that this file does not list gets `405 method-not-allowed`, with an `Allow` header. For
example, `GET /v1/auth/sign-in` gets `Allow: POST`.

## 5. Versions and changes

This is version 1. A change that breaks a client of version 1 needs a new path, `/v2`. Examples are
a field that goes away, a new required field in a request, or a new meaning of a status. A new
optional field in a response does not break a client (section 1 of `get-places.md`).

### 5.1 Changes

| Date        | Change                       | Why                                               |
| ----------- | ---------------------------- | ------------------------------------------------- |
| 5 Dec 2026  | first version (#10)          | accounts and sessions for PA#3                    |
| 14 Dec 2026 | password recovery and change | let users recover or update their credentials     |
| 14 Dec 2026 | display name updates         | let users change the name visible to their groups |
