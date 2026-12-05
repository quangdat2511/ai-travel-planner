# Decision 0001: Postgres for the database

Date: 5 Dec 2026. Issue: #6. Status: accepted.

## Context

Accounts, groups, spending caps and saved plans must stay after the server restarts. The deployed
app must run from 13 Dec 2026 until the teachers give the PA#4 grade. During marking, the teachers
install the dependencies, cut the network, and run the checks. So no test can need a database
server.

## Decision

The API stores its data in Postgres, through the `pg` driver.

- The deployed app uses a hosted Postgres with a free plan that does not expire. We propose Neon.
  Before #18 creates the database, it reads the current terms of the host.
- The tests use PGlite. PGlite is Postgres compiled to WebAssembly, and it runs inside the test
  process. The SQL of the tests is the SQL of production, and it needs no server and no network.
- The contract tests keep the in-memory repositories. They test the HTTP behavior, not the SQL.
- If `DATABASE_URL` is empty, the server uses the in-memory repositories and says so in its log. In
  this mode, a restart loses the data. This mode is for local work only.

## Options that we did not take

SQLite keeps the data in one file on the host. The file survives a restart only on a persistent
disk, and the free web plans of common hosts do not give one. A paid disk is outside the budget.

Some free Postgres plans expire after 30 days, or pause a project that nobody uses for a week. The
grade of PA#4 comes later than that. So the host must have a free plan without either limit.

## Rules of the schema

- Migrations are numbered SQL files in `apps/api/migrations/`, one `up` file and one `down` file
  each. `npm run migrate` applies every new migration. `npm run migrate:down` reverts the last one.
- The server does not start while a migration is not applied. It names the missing migrations.
- An id is a string of 1 to 64 characters from `a-z`, `0-9` and `-`, as in the contract.
- Money is an `integer` number of dong in a column whose name ends in `_vnd`, never below 0.
- A session token is never stored. The table holds its SHA-256 hash.
- The places are not in the database. They come from `data/`, which stays byte for byte the same as
  the published copy. A table that names a place holds its id only.

## What later issues add

- #10 adds sign-up, sign-in and sign-out on the tables `users` and `sessions`.
- #11 adds the invite links in their own migration, and the API of the group budget and the caps.
- #14 adds the tables of trips and plans in their own migration. Their shape comes from the contract
  of the plan API, which is written first.
