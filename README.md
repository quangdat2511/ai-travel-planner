# AI Travel Planner

A web app that builds a day-by-day schedule and spending plan for a weekend in Ho Chi Minh City.
It plans for one person, or for a group with a spending cap per member. It is the class project of
CSC13114, class 23KTPM1. The product brief comes from the product owners of the class.

This repository is at checkpoint PA#5, the final build. The public app is at
<https://ai-travel-planner-l9kk.onrender.com>, and it has all ten parts of section 4 of the brief.
The tag `pa5` marks the commit that the team handed in.

- [PA5.md](PA5.md): the deploy, the way back to the previous release, the SLO and its alert, and the
  walkthrough recording.
- [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md): the marks that the team claims, with the
  evidence for each criterion.
- [docs/manual-vs-agent.md](docs/manual-vs-agent.md): the time to make a plan by hand and with the
  agent.
- [docs/postmortem/](docs/postmortem/2026-12-15-eval-unanswered-tool-calls.md): the post-mortem of
  the eval gate that went red on 15 Dec 2026.
- [docs/contract/](docs/contract/): the specification of every endpoint.
- [AI-LOG.md](AI-LOG.md): what the team used AI tools for, and what it changed or rejected.

The evidence for the earlier checkpoints is in [PA2.md](PA2.md), [PA3.md](PA3.md) and
[PA4.md](PA4.md).

Team: Ngo Tran Quang Dat (23127341), Ho Van Khai (23127059), Nguyen Gia Huy (23127378).

## Start from a fresh clone

You need Node 22 (see `.nvmrc`) and npm 10.

```sh
git clone https://github.com/quangdat2511/ai-travel-planner.git
cd ai-travel-planner
npm ci
npm run check
```

`npm run check` runs every check below, in the same order as CI. It must end green.

To run the API and web app on your machine, copy `.env.example` to `.env` and set `CURSOR_SECRET`.
Then run `npm run dev` and open `http://localhost:5173` (or `http://localhost:3000/v1/places` for the
API directly). The API serves the 150 places of the shared dataset in `data/`.

## Data

The `data/` folder holds the shared dataset of the product owners of the class, export
`atp-data-export`. The product owners looked up each place on the web on 24 Nov 2026. The files are
byte for byte the same as the published copy. Prettier and git do not change them (`.prettierignore`
and `.gitattributes`). The export has no `dataset.json`.

| File                      | Content                                    | SHA-256 (first 16 characters) |
| ------------------------- | ------------------------------------------ | ----------------------------- |
| `places.json`             | 150 places, `p001` to `p150`               | `b2ef9a68dfea5e76`            |
| `menu_items.json`         | 602 menu items and tickets, prices in dong | `39614f40b9ee016c`            |
| `travel_time_matrix.json` | motorbike minutes and metres, 150 by 150   | `9a00dd2ccc3e06c3`            |
| `README.md`               | the rules of the dataset, in Vietnamese    | `cae5ae329e0ab99f`            |

A unit test (`apps/api/test/unit/dataset.test.ts`) holds the full hashes. When a byte changes, the
test fails. The API reads the three JSON files at start, in `apps/api/src/data/dataset.ts`. If a row
breaks a rule of the contract, the server stops and names the file and the place. `DATA_DIR` moves
the folder.

## Database

The API keeps accounts, sessions, groups, invite links, spending caps and check-ins in Postgres.
[Decision 0001](docs/decisions/0001-database.md) gives the reasons and the rules of the schema.

1. Set `DATABASE_URL` in `.env` to a Postgres database, for example
   `postgres://user:password@localhost:5432/atp`.
2. Run `npm run migrate`. It applies every migration in `apps/api/migrations/` that the database
   does not have.
3. Run `npm run dev`. The log ends with `data in Postgres`.

If a migration is missing, the server does not start. It names the migration and tells you to run
`npm run migrate`. `npm run migrate:down` reverts the last migration and deletes its data.

If `DATABASE_URL` is empty, the API keeps its data in memory, and a restart loses the data. The
tests never need a database server. The unit tests of the SQL run on PGlite, which is Postgres
inside the test process, and the contract tests use the in-memory repositories.

## Accounts

[`docs/contract/auth.md`](docs/contract/auth.md) specifies account, session and password
endpoints. A session token lasts 7 days. The server stores only its SHA-256. A password is stored
as a scrypt hash.

Authenticated endpoints take the user id from the session. No endpoint takes a user id from the client. The
agent sends a model only the interests and the visited places of a member
(`apps/api/src/users/profile.ts`), never a name or an email.

Users can change their password from their account page. To enable recovery by email, set the
public web origin and configure one of the email providers on the API server.

- `PASSWORD_RESET_PUBLIC_ORIGIN` is the HTTPS origin users open in their browser. For local
  development, use `http://localhost:5173` with the Vite web app.

To send through Gmail, enable 2-Step Verification for the sender account and create a
[Google App Password](https://support.google.com/accounts/answer/185833).
Set `GMAIL_USER` to the full sender email address and `GMAIL_APP_PASSWORD` to the generated
16-character password. The Gmail address becomes the sender and can send to other addresses.
Gmail takes precedence when configured. Render free web services block outbound SMTP on
[ports 465 and 587](https://render.com/articles/can-i-send-email-over-smtp-from-render).

To send through Resend, set the following.

- `PASSWORD_RESET_FROM` is a sender address on a domain verified in Resend.
- `RESEND_API_KEY` is the server-side key used to send the email through the
  [Resend Email API](https://resend.com/docs/api-reference/emails/send-email).

The SLO alert sends its email to `ALERT_EMAIL_TO`. It uses `RESEND_API_KEY` when it is present, and
the Gmail settings otherwise. Without `PASSWORD_RESET_FROM`, the sender is `onboarding@resend.dev`,
which delivers only to the address of the Resend account that owns the key.

For local development, set the origin and your provider's settings in the root `.env` and restart
`npm run dev`.
If the API starts with `data in memory, lost on restart`, sign up again after the restart before
testing recovery. To keep your test accounts across restarts, follow the [Postgres setup](#database).

Test with an email registered in that environment and wait five minutes between requests for the
same account. A `202` response confirms that the API accepted the request. For Gmail, check the
sender's Sent folder and the API logs. If the API logs `gmailReason: 'authentication'`, check
that the app password belongs to the configured sender account.
For Resend, check the API logs and the Resend dashboard. If the API logs `resendStatus: 401`, check the API key.
For `403`, check the key's sending permissions and verify the sender domain in Resend. Resend's
`onboarding@resend.dev` sender can only send to your own Resend account email.
[Resend error reference](https://resend.com/docs/api-reference/errors).

With Postgres, apply migration `0004_password_management` with `npm run migrate` before starting the
updated server. Changing or resetting the password ends all sessions for that account.

To make the test accounts, write a seed file like `apps/api/seed/accounts.example.json` in
`apps/api/seed/`. Git ignores every other file in that folder. Then run this command, with the path
of the file relative to `apps/api`:

```sh
npm run seed:accounts -- seed/accounts.json
```

The command makes each account, or updates the account that has the same email. It needs
`DATABASE_URL`, and it never prints a password.

## Groups

[`docs/contract/groups.md`](docs/contract/groups.md) specifies groups, the group total and invite
links. [`docs/contract/put-spending-cap.md`](docs/contract/put-spending-cap.md) specifies the
spending cap of one member.

- The user who makes a group is its owner. Only the owner changes the name and the total
  (`budgetVnd`).
- Any member can make an invite link. The link lasts 7 days, and the server stores only the
  SHA-256 of its token. A signed-in user who accepts the link joins the group once.
- Each member sets only their own spending cap. The owner cannot set the cap of another member.
- For a user outside the group, the group does not exist: every group path answers 404.

Section 6 of the spending-cap contract holds the team rule for a saved plan above a new cap. This
rule waits for the answer of the product owners.

## Deploy

The public deploy is one Docker service on Render, built from the `Dockerfile`. It serves the API
under `/v1` and the web build on the same origin. The database is a Neon Postgres project.
`render.yaml` holds the configuration of the service.

To make the deploy for the first time:

1. In Neon, make a project in the Singapore region. Copy its connection string.
2. In Render, choose New, then Blueprint, and select this repository. Render reads `render.yaml`.
3. When Render asks for `DATABASE_URL`, paste the Neon connection string. Render makes
   `CURSOR_SECRET` itself.
4. Wait for the first deploy. The container applies the missing migrations, then starts the
   server. The log ends with `data in Postgres`.
5. Write `apps/api/seed/demo-accounts.json` like `accounts.example.json`, with the four emails of
   `apps/api/seed/groups.example.json`. Git ignores this file, because it holds the passwords.
6. In your shell, set `DATABASE_URL` to the Neon connection string. Then seed the four test
   accounts and their group:

```sh
npm run seed:accounts -- seed/demo-accounts.json
npm run seed:groups -- seed/groups.example.json
```

The group seed makes the group of the four accounts, with a different spending cap for each
member. A second run updates the same group.

When a merge into main passes the CI checks, Render deploys again. If a migration fails,
the new container stops, and Render keeps the previous deploy.

To restart the server, open the service in the Render dashboard and choose Restart service. To
read the log, open the Logs tab of the service. The server never writes a secret to the log.

On the free plan, the service stops after 15 minutes without a request, and the next request waits
about one minute. Before a grading day, set an uptime monitor to request `/v1/places` every 10
minutes. One service that runs the whole month stays inside the 750 free hours of a month.

The browser code must hold no key. To make sure, download every JavaScript file of the deploy and
search it for the start of the key. Replace `<host>` with the host of the deploy and `<start>` with
the first 8 characters of the key. The count must be 0.

```sh
curl -s https://<host>/ | grep -o 'assets/[^"]*\.js' | while read -r file; do curl -s "https://<host>/$file"; done | grep -c '<start>'
```

When the model key arrives (#9), add its variable in the Render dashboard, never in `render.yaml`.
The Docker image also includes `opencode` (`opencode-ai`), so setting `OPENROUTER_MODE=headless` and
`OPENROUTER_MODEL=opencode/big-pickle` (plus `OPENROUTER_API_KEY` if required) works directly on Render.

## Checks

Each check is one command. CI runs the same commands, one job each, in
[`.github/workflows/ci.yml`](.github/workflows/ci.yml).

| Check         | Command                 | Tool                                       |
| ------------- | ----------------------- | ------------------------------------------ |
| Lint          | `npm run lint`          | ESLint with typescript-eslint, strict      |
| Format check  | `npm run format:check`  | Prettier. `npm run format` fixes files     |
| Type check    | `npm run typecheck`     | TypeScript `tsc --noEmit`                  |
| Unit tests    | `npm run test`          | Vitest                                     |
| Contract test | `npm run test:contract` | Vitest and supertest, against the API      |
| End to end    | `npm run test:e2e`      | Playwright, in the Chrome of the machine   |
| Changed tests | `npm run test:edits`    | `scripts/test-edits.mjs`, on pull requests |
| Secrets       | CI job `secrets`        | gitleaks, over every commit in history     |
| Eval gate     | CI job `eval`           | `eval:agent` (live model) + `eval.mjs`     |

The end-to-end tests are in `e2e/`, one file for each feature F1 to F11 of the PA#6 rubric. They open
the web build in a browser, and call the real API with the real SQL, dataset and agent. Postgres runs
inside the test server (PGlite). A fake model answers over HTTP, and the forecast is fixed, so the
tests need no key and no network. To run one feature, use for example `npm run test:e2e -- f05`. If a
test fails, its trace is in `e2e/test-results/`.

The check for changed tests stops a quiet change of a test. If a branch changes or removes a line of a
test that is on main, or switches a test off, the commit must say why, in a line
`Test-change: <reason>`. The eval requests and the published data follow the same rule. A new test needs
no reason. The check cannot judge a reason, so the reviewer reads it.

The `eval` job was off from 28 to 30 Dec 2026, because the earlier model made it pass and fail at
random, and OpenRouter refused the key for a time. The section "Model and spending cap" names the
model that the job uses now.

main is protected. A change reaches main only through a pull request, and all jobs above except
`e2e` and `test-edits` are required checks in ruleset `CI-rule`. The rule applies to admins too.
Force-push and branch deletion are off.

## Configuration and secrets

The API reads its configuration from environment variables, only in `apps/api/src/config.ts`.
`.env.example` lists every variable without a value. If the two lists differ, or if the example
file holds a value, a unit test fails. `.env` is in `.gitignore`. The `secrets` job in CI scans the
whole git history with gitleaks on every pull request.

## Model and spending cap

The deploy calls `deepseek/deepseek-v4.1-flash-1017` through OpenRouter (`reasoning.effort = low`,
no fixed provider). The key stays in the environment variables of the backend (`.env` locally,
Render for the deploy). It never reaches the browser. The variables on Render are:

| Variable                      | Value on the deploy                    |
| ----------------------------- | -------------------------------------- |
| `OPENROUTER_API_KEY`          | the team's OpenRouter API key (secret) |
| `OPENROUTER_BASE_URL`         | `https://openrouter.ai/api/v1`         |
| `OPENROUTER_MODEL`            | `deepseek/deepseek-v4.1-flash-1017`    |
| `OPENROUTER_PROVIDER`         | not set, so OpenRouter picks one       |
| `OPENROUTER_REASONING_EFFORT` | `low`                                  |
| `OPENROUTER_MODE`             | not set, so the default `api` applies  |

The client works with any provider that has an OpenAI-compatible `chat/completions` endpoint.

- Cost per plan: the first plan after the change of 23 Dec 2026 cost US\$0.0028 (`/ops`, plan
  `d5ef8c01`). The price depends on the provider that OpenRouter picks.
  A spending cap is configured on the OpenRouter API key.
- Model of the CI `eval` job: `deepseek/deepseek-v4.1-flash-1214:floor` with low reasoning since 28 Dec
  2026, and `upstage/solar-mini-4-5` before that. `:floor` picks the cheapest provider. One run has 22
  requests and used about 262,000 input tokens and 23,000 output tokens (mean of three runs on 28 Dec
  2026). At the lowest price of 30 Dec 2026 (US\$0.015 and US\$0.06 per 1M tokens), that is about
  US\$0.005.
- Provider: do not set `OPENROUTER_PROVIDER` on the deploy. The client allows no other provider
  when it is set. On 22 and 23 Dec 2026 the deploy had `relace/fp4`, OpenRouter no longer listed it,
  and every agent request failed with HTTP 404 (`PA5.md`, "The alert fired on the deploy").
- Retries and availability: transient HTTP `429` / `500` / `503` responses are retried after 10, 15,
  20, and 20 seconds inside the 90-second limit of the agent. If the call still fails, the API
  answers `503 model-unavailable` (`docs/contract/plans.md`, section 3).
- Daily quota: `InMemoryDailyPlanLimiter` (`PLAN_DAILY_LIMIT`, default 20 new plans for each account
  on each city day) answers `429 rate-limited` above the quota. It protects the key, because anyone
  who reads `PA3.md` can use the test accounts.

`apps/api/src/plans/model-client.ts` is the one place that calls the model:

- `OpenCodeModelClient` (`OPENROUTER_MODE=api`, the default) sends `chat/completions` requests to
  `OPENROUTER_BASE_URL` (including optional OpenRouter `provider.order` and `reasoning.effort`),
  with an `AbortSignal` and a timeout for each call. It counts the input and output tokens.
- `OpenCodeHeadlessModelClient` (`OPENROUTER_MODE=headless`) runs `opencode run --format json`. Use
  it only on a local machine that has the OpenCode CLI. On the free Render instance, the CLI used
  more than 512 MB, and Render stopped the instance (12 Dec 2026).
- `FakeModelClient` is a scripted client for the unit and contract tests. It makes no network call.

Earlier on 12 Dec 2026, OpenCode Zen free limits, Gemini free-tier rate limits, and headless CLI
memory limits were hit on Render (`AI-LOG.md`, D11–D12) before migrating to OpenRouter.

## Eval CLI

The planning agent can be run from the command line on a JSONL requests file (used for the dev set
in PA#3 and the lecturer's held-out set in PA#4). `travel-eval/eval.mjs`, `travel-eval/dev-set/`,
and `travel-eval/data/` are kept byte for byte as published.

```sh
# 1. Run the agent on a requests file (writes plans.jsonl and tool-log.jsonl)
npm run eval:agent -- --data travel-eval/data \
  --requests travel-eval/dev-set/requests.jsonl \
  --out runs/dev

# Or specify explicit output paths:
npm run eval:agent -- --data travel-eval/data \
  --requests travel-eval/dev-set/requests.jsonl \
  --plans runs/dev/plans.jsonl \
  --tools runs/dev/tool-log.jsonl

# 2. Score the run with the unmodified eval checker
node travel-eval/eval.mjs --data travel-eval/data \
  --requests travel-eval/dev-set/requests.jsonl \
  --plans runs/dev/plans.jsonl \
  --tools runs/dev/tool-log.jsonl
```

- **Model host for held-out runs**: `openrouter.ai` (`https://openrouter.ai/api/v1`). The CLI
  makes no other outbound network requests — places, menus, travel times, and weather are all read
  from `<dataDir>` (never Open-Meteo or any third-party host).
- **Environment (`marking.env`)**: `npm run eval:agent` needs only the OpenRouter model variables
  (`OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL=https://openrouter.ai/api/v1`, and
  `OPENROUTER_MODEL=upstage/solar-mini-4-5`) — no `CURSOR_SECRET`, `DATABASE_URL`, or `.env` file.
  Keep `marking.env` outside git (it is in `.gitignore`) and outside the submission zip; attach it
  beside the zip on Classroom and revoke the key after grading.
- **Frozen weather**: `get_weather` reads `<dataDir>/weather.json` directly and respects the 7-day
  forecast window (`asOf` to `asOf + 6`). It never calls a live forecast API.
- **Fault tolerance & budget invariant**: every request produces one JSONL line in `plans.jsonl`
  (even if the model fails or hits a limit, the runner returns the best non-over-budget draft and
  continues the batch), and `plans.jsonl` / `tool-log.jsonl` are appended after each request.
- **Verbatim tool logging**: every model tool call is logged to `tool-log.jsonl` before validation
  (invalid JSON arguments are logged as raw strings), and `toolCalls` and `seconds` in `plans.jsonl`
  match the actual run. `perPersonCost` is always computed in code from the dataset menu.
- **Two-step confirmations in CLI mode**: as described in `travel-eval/README.md`, batch CLI mode
  has no interactive UI approval prompts; the agent selects places and produces the validated draft
  autonomously within the three hard limits (2 repair rounds, 12 tool calls, 90 seconds) and never
  saves to any shared group.
- **Team custom requests**: `eval/team-requests.jsonl` contains 10 cases. The injection cases cover
  spending caps, profile access, cost calculation, and tool limits. A regular request for
  budget-friendly food and cafés checks that those preferences still produce a plan.

## Assistant permissions

The coding assistant follows [CLAUDE.md](CLAUDE.md). Its permissions are written down in three
tiers in `.claude/settings.json`, which Claude Code enforces.

Allowed, with no question:

- read the code, and run the six checks and `npm run dev`
- use read-only `git` and `gh` commands
- commit on a branch
- edit `apps/api/src/` and the unit tests

Ask first:

- install, update or remove a package
- push, make a tag, or call `gh api`
- open, merge or close a pull request
- edit the contract, the contract tests, the place data or the CI workflow
- edit the rules file, the lint and format rules, or `.env.example`

Never:

- read or edit `.env`
- force-push, push to main, or delete a remote branch or tag
- skip the hooks, or merge with `--admin`
- change the repository or its branch protection with `gh api` or `gh repo edit`
- run `rm -rf`

These rules match command prefixes, so they are a guard, not a sandbox. The never list in
`CLAUDE.md` is the rule, and a human checks every pull request.

## Credits

The place data comes from the shared class dataset. Each place lists the web pages that its hours
and prices come from, in `sources`. No data comes from Google Maps or Google Places.

- Map data and routes: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors,
  under the ODbL.
- Travel times: [OSRM](https://project-osrm.org/) on OpenStreetMap roads, converted to motorbike
  minutes by the product owners.
- Weather for the `get_weather` tool: [Open-Meteo](https://open-meteo.com/), CC BY 4.0.
- Photos: [Wikimedia Commons](https://commons.wikimedia.org/). Each photo keeps the author and the
  license, and links to its page. The product owners list the photos in
  `travel-eval/data/places.json`. `apps/api/src/data/place-photos.json` holds only photos with an open
  license: 93 places have an own photo, a few of them from Flickr. The other 57 places show a photo of
  a place of the same type, with a note that it is an illustration.

The brief asks for the credits of OpenStreetMap, Wikimedia and Open-Meteo in the product. The
product shows these credits next to the data.
