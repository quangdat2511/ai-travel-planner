# `GET /v1/version`: contract, version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 22 Dec 2026

This file is the specification of one endpoint. The tests in `apps/api/test/contract/` test the
server against it. If the code and this file disagree, the code is wrong.

The endpoint tells a reader which commit of the repository the deploy runs. The PA#5 markers
compare it with the commit of the tag `pa5`. The footer of the web app shows the same value.

## 1. Request

```http
GET /v1/version
```

The request needs no session and no body. The server ignores a query string.

## 2. Response

`200 OK`, `Content-Type: application/json`, `Cache-Control: no-store`.

```json
{ "commit": "8c03e25b7e0f4d6a9c1b2e3f4a5b6c7d8e9f0a1b", "shortCommit": "8c03e25" }
```

| Field         | Rule                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| `commit`      | the full commit hash of the deploy, 40 lowercase hexadecimal characters |
| `shortCommit` | the first 7 characters of `commit`                                      |

The host gives the hash to the server in the variable `RENDER_GIT_COMMIT`. If the variable is not
set, for example on a developer machine, both fields are `null`. The server never makes up a hash.

## 3. Errors

Any other method on this path gets `404 not-found`, as section 2 of [`get-places.md`](get-places.md)
says for every unknown path.

## 4. The footer

The server also writes the commit into each page of the web app that it serves, before `</head>`:

```html
<meta name="atp-commit" content="8c03e25b7e0f4d6a9c1b2e3f4a5b6c7d8e9f0a1b" />
```

The footer reads this tag and shows the first 7 characters, linked to the commit on GitHub. So the
footer needs no request. If the hash is not 40 lowercase hexadecimal characters, the page has no
tag and the footer shows no version.
