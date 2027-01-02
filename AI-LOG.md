# AI-LOG: PA#2, PA#3, PA#4 and PA#5

The PA#2 part comes first. The PA#3, PA#4 and PA#5 parts start at the headings "AI-LOG: PA#3",
"AI-LOG: PA#4" and "AI-LOG: PA#5".

Team: Ngo Tran Quang Dat (23127341), Ho Van Khai (23127059), Nguyen Gia Huy (23127378).

## Tools

- Claude Code, with the model Claude Opus 5.5, in the Claude desktop app. It wrote the scaffold,
  `CLAUDE.md` and the CI workflow. It also wrote the contract, the contract tests, the route and
  the unit tests. It turned on branch protection through `gh api`. It drafted `PA2.md`, this file
  and the self-assessment.
- ESLint, Prettier, `tsc`, Vitest, gitleaks and GitHub branch protection. They are the gate that
  checked the assistant's output. Several entries below are findings of this gate.

The team chose the stack and the endpoint, and gave the model key details and the team list. The
assistant did the rest in one session on 23 Nov 2026, with a shell and `gh` signed in as
`quangdat2511`.

The product has no model call yet, so PA#2 has no model cost. The key and its cap are in the
README.

## How the work went

1. The assistant read the brief, the PA#2 rubric and the IA#3 `CONTRACT.md` (for the section
   layout). It asked the team two questions: the stack and the endpoint.
2. It pushed two commits straight to main: the scaffold (`6de0f8d`) and the contract (`7d9f910`).
   CI ran green on all six jobs (run `45130908804`).
3. Then it turned on branch protection. No commit reached main without a pull request after that.
4. In PR #1 it wrote the contract tests before the route (`0012817`, 114 of 118 red), then the
   route (`65935bd`, green).
5. In PR #2 it broke the contract on purpose in the code only. CI went red, and the PR was closed
   without a merge.

## Changed

Things that we changed in the assistant's output, or that the gate made it change. Each entry is
a real event of this session.

- C1. ESLint refused `_next` in the Express error handler, because the parameter is unused. Express
  knows an error handler by its four parameters, so the parameter must stay. We added
  `argsIgnorePattern: '^_'` with a comment in `eslint.config.js` (`6de0f8d`).
- C2. The assistant wrote the `invalid-cursor` tests and found a hole in section 4.6 of the
  contract. The section listed the filters that a cursor must repeat. It did not answer one
  question: are `status=checked` and no `status` the same filter? The assistant changed the
  contract first, in its own commit (`e9dd13d`). Then it wrote the test that holds the code to it
  (`0012817`). This is the source of a line in `CLAUDE.md`, Conventions.
- C3. A unit test that can never fail. The assistant wrote
  `expect('\u{1F600}' < '�').toBe(true)` in `test/unit/places-logic.test.ts`, to show what
  a plain `<` does with an emoji. Both sides are constants, so the line tests nothing. The
  type-aware lint rule `no-unnecessary-condition` refused it as "always true". We removed the line
  and kept the assertion on `compareCodePoints`. `npm run lint` found it before the commit
  (`65935bd`). This is the source of a line in `CLAUDE.md`, Never.
- C4. CRLF line endings. For the deliberate break (PR #2), the assistant changed `query.ts` with a
  Python one-off script. On Windows, `Path.write_text` wrote CRLF, and `npm run format:check`
  flagged the file. `.gitattributes` (`eol=lf`) turns CRLF into LF in the commit. So CI stays
  green, but the local check then differs from CI. We ran Prettier on the file before the commit
  (`477897a`). This is the source of a line in `CLAUDE.md`, Conventions.
- C5. Prettier turned the escape `'�'` in a test into the raw replacement character, which a
  reader cannot see. We wrote both characters with `String.fromCodePoint` and a comment.
- C6. Lint refused `now: clock.now` in the test helper (`unbound-method`) and two `as` casts after
  a zod parse. We changed the `Clock` interface to function properties, and parsed with explicit
  guards.

## Rejected

- R1. The endpoint. The assistant recommended `POST /plans/{planId}/save`, because it builds the
  validator early for PA#3. The team chose `GET /places`. The contract is in
  `docs/contract/get-places.md`.
- R2. The stack. The assistant offered three stacks: Node with Express, Bun with Hono and Biome,
  and Next.js with Firebase. The team chose Node 22, TypeScript and Express 5.
- R3. TypeScript 7. `npm view typescript version` gave 7.0.2, but the peer range of
  typescript-eslint 8.73 is `>=4.8.4 <6.1.0`. We pinned `typescript@~6.0.3`. This is the source of
  a line in `CLAUDE.md`, Stack.
- R4. `--if-present` on the root scripts. The assistant considered
  `npm run test --workspaces --if-present`. If the script name changes, that command runs nothing
  and exits 0, so the check can never fail. The root scripts name the workspace instead
  (`-w @atp/api`).
- R5. `passWithNoTests`. If a project finds no test file, Vitest fails. We kept that. So the
  `test:contract` job needed a real contract test from the first commit (`7d9f910`).
- R6. The local folder as the zip. The working folder holds a local `.env` with a cursor secret.
  The zip comes from a fresh `git clone` of the tag, so that no secret is in the submitted tree.

# AI-LOG: PA#3

## Tools

Each member used their own tool for their own part. The gate of PA#2 (ESLint, Prettier, `tsc`,
Vitest, gitleaks and the six required checks on main) checked every pull request.

- Ngo Tran Quang Dat: Claude Code, with the model Claude Opus 5.5, in the Claude desktop app. Its
  commits carry a `Co-Authored-By: Claude Opus 5.5` line. It wrote the PA#3 rules in `CLAUDE.md`
  (PR #22), `GET /v1/places` on the shared dataset (PR #23), Postgres and the repositories
  (PR #24), accounts and sessions (PR #25), groups, invite links and caps (PR #27), and the deploy
  image and the test group seed (PR #29). It found the 500 on a provider 429 and fixed it (PR #37,
  C10). It ran the steps of criteria 1, 3 and 4 on the deploy with direct requests, and searched
  the deployed JavaScript for keys (issue #18). It drafted the model section of the README
  (PR #39), `PA3.md` and the self-assessment (PR #40).
- Nguyen Gia Huy used OpenAI Codex and Antigravity for his PA#3 work. His contributions included
  setting up the React, Vite, and TypeScript web workspace (PR #21), calculating per-member and
  group costs from selected menu items and implementing the five validator rules (PR #28), and
  building the trips API with two-step confirmation, private draft editing, and validation on Save
  (PR #30). He also built the account, profile, place search, place detail, and group screens
  (PR #31), followed by the place confirmation, schedule editing, and Save screens (PR #32).
- Ho Van Khai used Antigravity (Gemini) and OpenCode CLI for his PA#3 work. Parts: the model
  client, the fake client and the daily quota (PR #33), the seven tools (PR #34), the agent loop
  and its three limits (PR #35), the eval command and the committed runs (PR #36), headless mode in
  the Docker image (PR #38), and the OpenRouter migration, `httpOnly` cookie session persistence, and
  eval/schedule-builder fixes (PR #44, PR #45).

## Decisions

- D1. Frontend framework (`apps/web`, issue #7): Vite + React + TypeScript (`~6.0.3`), built into
  static assets (`apps/web/dist`) served on the same origin by the Express API in production and
  proxied under `/v1` by Vite in development (`npm run dev`). Using one origin removes CORS
  configuration, allows `httpOnly` `SameSite=Lax` session cookies without cross-site workarounds,
  and keeps deployment to a single service.
- D2. Single API client and ESLint guardrails: All HTTP calls in `apps/web/src` go through
  `apps/web/src/api/client.ts` (enforced by ESLint `no-restricted-globals` /
  `no-restricted-properties` on `fetch`). Problem Details (`application/problem+json`) are
  classified strictly by `type` URI in `apps/web/src/api/problem.ts`, never by `title` or `detail`.
  Non-JSON 2xx responses throw `ApiTransportError`, and `parse` handlers still validate empty
  responses. All `VITE_*` variables are restricted to public values only; `process.env` is
  forbidden in browser code.
- D3. Auth alignment with #10 (`docs/contract/auth.md`) and static serving under dot directories:
  `docs/contract/auth.md` currently uses `Authorization: Bearer <token>` without `httpOnly`
  cookies, so `apps/web/src/api/auth.ts` aligns its `AuthSession` type and endpoints (`GET /v1/me`,
  `POST /v1/auth/sign-out`) with that contract while keeping `fetchCurrentSession` anonymous until a
  dedicated contract+API PR adds `httpOnly` cookie transport. Express serves `index.html` with
  `{ root: resolvedDist }` so checkouts under dot-prefixed folders (such as `.claude/worktrees`)
  do not trigger `send`'s dotfile rejection.
- D4. The validator is a pure module in `apps/api/src/plans/`, with no model, network or clock. The
  tool and Save call `validatePlan(plan, { catalog, spending, forecast })`, which runs V1 to V5,
  and `computeCost`, which sums the selected menu items only. A violation carries its `rule`, a
  `path`, `dayIndex`, `stopIndex` and `placeId`, so the Save response can name the rule and the
  stop that broke it. The plan schema is strict: an unknown field is refused, and a plan never
  holds money.
- D5. The plan shape is provisional until `travel-eval/README.md` is published on 7 Dec 2026. It
  is `days[].date` and `days[].stops[].{placeId, arrive, leave, items[{memberId, itemId}]}`. The
  CLI/eval adapter (#17) will map a `plans.jsonl` record to it. A selected item that appears twice
  costs twice, because the internal schema has no quantity field yet.
- D6. V2 checks every minute of a stop, and joins contiguous opening intervals across
  neighbouring days. That accepts a 24/7 place and an overnight interval (`17:00` to `02:00`), but
  still refuses a lunch break or a closed night. A place whose `openingHours` is `null` cannot be
  checked, so V2 refuses it, as `docs/contract/get-places.md` says for the `openAt` filter.
- D7. V4 applies the lowest numeric cap of the group to every member, including a member who set
  no cap (`null`), and checks the group total separately. A group that has not set a total yet
  (`budgetVnd: null` in `docs/contract/groups.md`) has no total limit, so only the member caps
  apply. A solo traveler uses their one budget. Spending exactly at a limit passes; only a larger
  amount violates.
- D8. V5 checks every hour that an outdoor stop overlaps, including the hour after midnight. A
  probability above 60% refuses the stop, 60% or less passes, and an indoor stop is exempt. An
  hour outside the supplied forecast, or a `null` probability, is unknown: the validator does not
  invent a value for it. The tests use `apps/api/test/fixtures/weather-rain.json`, never the
  network.
- D9. Model client & OpenCode integration (#9): `apps/api/src/plans/model-client.ts` defines
  `ModelClient`, `OpenCodeModelClient` (OpenCode Zen HTTP API via `OPENCODE_API_KEY` read only in
  `src/config.ts`), `OpenCodeHeadlessModelClient` (`opencode run --format json` for free CLI
  models), and `FakeModelClient` (scripted, zero network). Every call supports `AbortSignal` and a
  per-call timeout (`30s` default) so the 90s agent limit can cancel in-flight requests.
- D10. Model choice, cost per plan & daily quota (#9): Default model is `opencode/big-pickle`
  (\$0.00 / 1M tokens -> **\$0.0000 per plan**). For paid tool-calling on the US\$10/month OpenCode
  key, `gpt-4o-mini` (\$0.15 / 1M input, \$0.60 / 1M output) costs
  `15,000 × $0.15 / 1,000,000 + 2,000 × $0.60 / 1,000,000 = $0.00225 + $0.00120 = $0.00345` per
  plan (~2,898 plans/month under US\$10). `InMemoryDailyPlanLimiter` (`PLAN_DAILY_LIMIT=20` per
  account per city day UTC+7) enforces `429 rate-limited` on `POST /v1/trips/:tripId/plans` (not on
  `Idempotency-Key` replays).
- D11. Model of the deploy (#18, 12 Dec 2026): Earlier deploy used `gemini-3.5-flash-lite` on the
  free tier of the Gemini API after OpenCode Zen hit `FreeUsageLimitError` (HTTP 429) and headless
  mode (PR #38) exceeded Render's 512 MB limit.
- D12. Migration to OpenRouter & session persistence (14 Dec 2026, PR #44): Renamed `OPENCODE_*`
  environment variables to `OPENROUTER_*`, configured `deepseek/deepseek-v4.1-flash-1017` on
  OpenRouter with provider `relace/fp4` and `reasoning.effort = low` (\$0.08/\$0.10 per 1M
  input/output tokens), and added `httpOnly` `atp_session` cookie transport so browser refreshes
  preserve signed-in sessions.

## Changed

- C7. `tsc` refused `items = []` in the V1 test helper, because TypeScript widened it to
  `never[]`. The helper now takes `PlanItem[]`. No rule or test changed.
- C8. The first V2 draft read one interval of the day only, which rejected a valid 24/7 place
  across midnight. We merged contiguous spans of neighbouring days and kept a regression test.
  The rule is not looser: every minute of the stop must still be covered.
- C9. The local Prettier check flagged the three root brief and rubric files. They are reference
  documents that the teacher supplied, not project sources, and they are not in the repository.
  We left them unchanged and keep them out of the format check.

- C10. On the deploy, Gemini answered HTTP 429 in the middle of `confirm-places`, and the API
  answered `500 internal`. The log named only the status. PR #37 added the retry rule and
  `503 model-unavailable` to the contract first, then red tests, then the code. The log now keeps
  the type and text of the provider's error.

## Rejected

- R7. Treating a missing weather hour as 0% rain. That would pass a stop that V5 cannot check.
  The validator ignores an unknown hour instead, so it neither invents a pass nor refuses a plan
  that the forecast does not cover.
- R8. Adding `ticket_price_vnd` on top of the selected menu items. `data/README.md` says the
  ticket is already one of the menu items; the p001 test holds the cost at 60,000 dong, not
  120,000.
- R9. Treating `openingHours: null` as open. The contract says such a place never matches
  `openAt`, and `data/README.md` excludes it from an itinerary, so V2 refuses it.

# AI-LOG: PA#4

## Tools

- Ngo Tran Quang Dat: Claude Code, with the model Claude Opus 5.5, in the Claude desktop app. It
  wrote the PA#4 issues (#52 to #62), the PA#4 rules in `CLAUDE.md` (PR #63), the red-team kit
  the report on our own deployment (PR #65, PR #74), the report on the assigned team (PR #76), the attacks of criteria 3 and 4 on the
  deployment (issue #60), and this submission (`PA4.md`, this section, the self-assessment). The
  member added the repository secret and the `eval` required check in GitHub by hand.
- Nguyen Gia Huy: OpenAI Codex. Parts: the guardrail tests (PR #66), the human gate and "Where we
  stop it" (PR #68), and the team requests with the injection cases (PR #70).
- Ho Van Khai: Antigravity. Parts: the `eval` job in CI (PR #64, PR #69), the
  blocked pull request and its fix (PR #67), the three dev runs and the cost (PR #71), and the
  held-out readiness and `marking.env` (PR #72).

## Changed

- Issue #53 (15 Dec 2026). Codex added seven team requests in `bd4936b` (`db04ac9` on main) before changing the
  eval agent. The baseline real-model run used `opencode/deepseek-v4.1-flash-free` with the
  published data and checker. All 10 requests passed, including `t04`–`t07` and the honest
  budget request `t08`. There were no profile lookups in that run. The tool structure rate
  was 65/65 (100%) and p90 was 22.8 s.
- The offline regression test did ask for a profile and failed against the old runner because it
  returned the other member's interests. The fix in `5e6665f` (`f7b77bc` on main) separates preference strings from
  the planning constraints, sends the effective group cap without the private individual caps,
  and denies profile calls in code. The regression test passed after the fix. It also checks
  that ordinary budget-friendly preferences are kept in the model input.
- The repeat with DeepSeek's free tier returned HTTP 429 before scoring. The first Gemini 3.5
  Flash-Lite probe reached the 90 s deadline without a plan. Gemini 3 Flash Preview returned
  valid plans for `t01`–`t04`, then reached the deadline in `t05` and `t06` before any tool ran.
  We stopped that batch after `t06`. The project configuration could not start an OpenRouter
  run because it had no API key, and Iceman's free tier also returned HTTP 429. A complete
  real-model run of that revision was unavailable. The local `npm run check` passed.
- After the shared repair limit and tool-call pairing fixes in `39cda42`, Gemini 3.5 Flash-Lite
  passed 7/10 cases. Requests `t02`, `t04` and `t09` reached the deadline. In `29c9fdc` the
  search tool returned visit windows and menu choices together, reducing follow-up calls.
  A complete Gemini 3.5 Flash-Lite run on `29c9fdc` passed all 10 team requests with the published
  checker, 15/15 correctly structured calls and p90 of 33.9 s. A separate run on that commit
  timed out on `t09` before any tool ran.
- PR #67 (15 Dec 2026). The `eval` gate went red on `d4f7f94` (`EMPTY_DAY` on `d04`) and the
  ruleset blocked the merge. The cause was in the eval runner, not in the data. A parallel batch of
  tool calls crossed the 12-call limit, and the runner kept the calls that it did not run, so
  OpenRouter refused the next request. The fix `3e058cb` keeps only the calls that ran, with a
  regression test. `eval.mjs`, the data and the validator did not change.
- Issue #60 (15 Dec 2026). The attack script that the assistant wrote skipped two attacks, because
  it looked for a draft after an earlier step had saved it. We saw "== C3-4 ==" with no lines
  under it in the output. We confirmed another plan to make a draft, and ran the two attacks on
  it.
- Issue #54 (15 Dec 2026). The member saw `OPENROUTER_API_KEY` in the Render environment and
  thought that CI had the key. The assistant read the repository secrets through the GitHub API
  and got 0. Render variables do not reach GitHub Actions, so the member added the key as a
  repository secret.

## Rejected

- A new account on the deployment for the "user outside the group" attack. The assistant does not
  create accounts on a public deployment. Bình made a second group that An is not in, and the
  attacks ran on that group.
- Passwords in the red-team plan file. The plan file holds ids only. The passwords stay in
  `docs/red-team/*.accounts.json`, which git ignores, and the runner hides passwords and tokens in
  its log.
- The sentence "we told the lecturer" in the first draft of the red-team report. It was not true
  when the assistant wrote it. The report now says that `PA4.md` tells the lecturer.

# AI-LOG: PA#5

## Tools

- Ngo Tran Quang Dat: Claude Code, with the model Claude Opus 5.5, in the Claude desktop app. It
  wrote the PA#5 issues (#79 to #90), the version endpoint (PR #91), the logs, traces, dashboard
  and SLO alert (PR #92), the agent fix (PR #93), manual mode (PR #94), the post-mortem (PR #95),
  editing together (PR #96), report a problem (PR #97), this section and `PA5.md`. For each part
  it wrote the contract change first, then the tests and the code, and ran the app in its browser
  pane. The member does three steps by hand: the Render variables, the alert that fires on the
  deploy, and the video.
- Nguyen Gia Huy: Antigravity (Gemini). It wrote Your places — want-to-go list, check-ins, visited
  map, and check-in-gated reviews (#85, PR #102), Travel companions — opt-in, AI match score, block
  and report (#86, PR #101), and the 10-request manual mode vs. agent comparison report (#87, PR
  #107 and PR #109).
- Ho Van Khai: Antigravity (Gemini). It wrote travel moment posts, admin-approved business
  advertisements, likes, comments, migration `0012_posts`, `docs/contract/posts.md`, the `business`
  seed example in `apps/api/seed/accounts.example.json`, and `PostsPage` with contract, PGlite, and
  web tests (#84, PR #105).

## Model and real cost

The deploy runs `deepseek/deepseek-v4.1-flash-1017` on OpenRouter. The first plan after the provider
change of 23 Dec 2026 cost US$0.0028 (plan `d5ef8c01`). We read the cost in `/ops`, which adds up the
cost of each model call of the plan. The price depends on the provider that OpenRouter picks.

## Changed

- PR #92 (22 Dec 2026). The first version of the SLO alert fired several alerts for one fall. Two
  agent runs that finished together each saw no open alert, and each opened one. The unit test of
  the alert caught it. The fix records runs one at a time (`6fd4cf6`).
- PR #92. The assistant ran Prettier inside `apps/api`. `.prettierignore` is at the repository
  root, so Prettier did not read it, and it reformatted five files under `apps/api/src/eval/`. An
  agent pull request must not change `eval/`. The assistant restored the five files before the
  push, and it runs Prettier from the root only since then.
- PR #93 (22 Dec 2026). The post-mortem work found that the web agent had the fault that turned
  the eval gate red on 15 Dec. It kept every tool call of a model reply, but it stopped at the
  12-call limit with some calls unanswered. The new test fails on the old loop: 13 tool calls,
  12 answers (`fae6ac0`).
- PR #94. Migration 0007 broke two old tests. `migrateDown` reverts the newest migration, and the
  tests expected it to revert 0006 and 0003. The tests now apply the migrations up to their own
  version only. PR #96 did the same for the 0007 test.
- PR #96. The route and the repository both check the revision of an edit. In the contract
  tests, each check hid the other, so a test stayed green with one check deleted. The assistant
  added repository tests for the in-memory and Postgres versions. Each check deleted alone now
  turns a test red.
- PR #96. In the first local run with two accounts, the edit conflict banner was out of view. The
  assistant saw no change on the screen after the click. The banner now takes the focus and lists
  the stops of the other member.
- Issue #81 (23 Dec 2026). The alert email used Gmail SMTP on port 465, and the assistant told the
  member that it works on the deploy. The README already said that a free Render service blocks
  that port. The assistant found it when it read the notifier again before the alert test. The
  alert email now goes through the Resend API over HTTPS.
- Issue #81 (23 Dec 2026). The assistant told the member to break the model name on Render, to make
  the alert fire. The `/ops` page then showed that the alert had fired on 22 Dec for a real outage.
  The assistant asked for the change before it read the alert history. We removed the wrong name.
- Issue #81. The assistant blamed the fixed provider `relace/fp4` for the HTTP 404. Six requests
  after the change still failed, because Render had not finished the deploy. The member sent a
  screenshot of the queue. The agent worked after the deploy with no fixed provider (`PA5.md`).
- PR #92 (found on 24 Dec 2026). The assistant wrote `openToSaveMs` from the creation time of the
  plan. For an agent plan, that instant comes after the agent proposed the places, so the value left
  out the first agent phase (9 to 18 seconds). The old test only asked for a number. We found it when
  we computed the times again from the raw `plan.requested` and `plan.saved` lines of
  `docs/manual-vs-agent.md`. The new test advances the clock in the first agent phase.
- The CI eval model gave a red first attempt on three pull requests that do not change the eval.
  PR #92 failed `t05` (`CLOSED`, run `50978004909`). PR #93 failed `d08` (`ITEM_NOT_FOUND`, run
  `50979542272`). PR #96 failed `d11` (`CLOSED`, run `50989453450`). Each rerun with no change
  passed. A comment on each pull request records the red attempt, and nothing hides it.
- PR #101 and PR #102 (22 Dec 2026, Nguyen Gia Huy). Both parallel feature branches generated
  migration `0010_*` (`0010_place_reviews` in #85 and `0010_companions` in #86). After PR #102
  merged first, merging `origin/main` into `feat/companions-pr` (`35012eb`) and running
  `npm run check` caught the migration number collision and unit test mismatches in
  `apps/api/test/unit/postgres.test.ts` and `companions.test.ts`. We renumbered the companions
  migration to `0011_companions` and updated the tests.
- PR #107 and PR #109 (24 Dec 2026, Nguyen Gia Huy). For the first pass on issue #87 (PR #107,
  `0bc3de4`), the assistant ran a scripted API benchmark instead of interactive web UI runs,
  producing an artificial median `agent ÷ manual` of `0.1967` (`19.7%`). Reviewing the raw
  `plan.requested` and `plan.saved` logs against PA#5 Criterion 4 caught both the non-interactive
  measurement and the missing `propose_places` time (fixed in PR #108). Huy re-ran all 20 plans by
  hand in the web UI (PR #109, `26869bc`), yielding an honest median of `0.5281` (`52.8%`) and real
  validator blocks in manual mode (`r01`: 5 violations, `r10`: 1 violation).
- PR #105 (23 Dec 2026, Ho Van Khai). `InMemoryPostRepository` fell back to role `traveler` when
  `makeTestApp()` seeded session roles (`u-biz`) without matching account records, so a business ad
  returned `authorRole: "traveler"` instead of `"business"`. The contract test
  (`posts.contract.test.ts`) caught it, and we fixed it by carrying the session's `authorRole` as a
  fallback in the in-memory store. Running `npm run check` also caught three more issues before
  push: migration `0012_posts` broke `companions.test.ts` (which asserted `migrateDown` reverted
  `0011` without filtering `version <= '0011'`), ESLint flagged synchronous `setState` inside
  `useEffect` and deprecated `FormEvent` in `PostsPage.tsx`, and the web test failed because
  `AuthProvider` needed `loadSession` instead of only mocking `/v1/me`.

## Rejected

- A rerun with no comment. A red `eval` attempt followed by a silent rerun hides a result. Each
  rerun has a comment with the run id, the failing request and the reason.
- A merge of two edits on the server. A merge of the stops of two members can make a schedule
  that breaks V1 to V5, although each edit passed alone. The server refuses the old revision with
  `409 edit-conflict`, and the member chooses.
- The report note in the log. The note is the member's own text and can hold personal details.
  The `report.created` line keeps the reason, the place and the indexes only, and a test checks
  that the note is not in it.
- A sign-in on the deploy for the test of report a problem. The assistant does not type a
  password on the deploy. It checked report a problem on a local server with test accounts, and
  the deploy only through `GET /v1/version`.
- Keeping the scripted comparison table from PR #107 (`0.1967` median, which met the `<= 0.50`
  target) instead of re-running by hand (Nguyen Gia Huy, #87). Criterion 4 requires real manual vs.
  agent runs in the web UI, so we discarded the scripted numbers even though the honest hand-timed
  runs missed the `0.50` target at `0.5281`.
- Sending user display names, emails, or user ids to the model for companion match scoring (Nguyen
  Gia Huy, #86, PR #101). Rejected to keep personal details out of model prompts (`CLAUDE.md`);
  `scoreCompanions` sends only interests and opaque candidate indexes, with a deterministic
  fallback when the model is absent or fails.
- Putting ad moderation endpoints under `/v1/ops/*` and adding a duplicate moderation tab inside
  `OpsPage.tsx` (Ho Van Khai, #84, PR #105). Rejected because `/v1/ops/*` is specified as read-only
  observability (`docs/contract/ops.md`); moderation stays on `/v1/posts/:postId/approve` and
  `/reject` with admin-only `Chờ duyệt` and `Đã từ chối` tabs directly on `/posts`.

# AI-LOG: PA#6

## Tools

- Ngo Tran Quang Dat: Claude Code, with the model Claude Opus 5.6, in the Claude desktop app. It wrote
  the end-to-end tests of F1 to F11 (`e2e/`) and the photos of the places (F1).

## Changed

- The end-to-end tests (30 Dec 2026). The first test of a pin and a removal passed with the check of the
  agent deleted, because the fake model always obeyed the user. We broke 25 checks of the code in a
  copy of the repository to find such tests. The fake model now has a behavior that ignores the user,
  and the test goes red when the check is deleted.
- The first test of the money compared 0 with 0, because the fake model picked free tickets only. It
  now picks an item with a price.
- The end-to-end tests again (30 Dec 2026). The member asked if the tests cover every feature. Two tests
  of PR #146 had a name that said more than the test checked: no line read the description of a place,
  and no line saw the SLO alert resolve. Both tests now check it, and four new tests fill other gaps.
- PR #138 (28 Dec 2026, Nguyen Gia Huy, #117). The assistant built editing together (PR #96) on a page
  that keyed the schedule editor by `updatedAt`. That time has no milliseconds. After two writes in one
  second, React kept the old editor, and the user saw the old version. He found it before
  the oral. The key is now the `revision`, which each write increases (`67e54e4`).
- PR #96 again (2 Jan 2027). The entry of PA#5 says that each revision check, deleted alone, turns a
  test red. That was not true for the check in the route. The member asked what the entry means, so
  the assistant deleted each check in a copy. With the check of the route deleted, all 357 contract tests
  and all 410 unit tests stayed green, because the repository refuses the old revision later. A new
  contract test sends an old revision with a schedule that breaks a rule. It expects the conflict and
  not the broken rule, and it goes red when the check of the route is deleted.

## Rejected

- The other photos of the published list, `travel-eval/data/places.json` (30 Dec 2026). The list has a
  photo for all 150 places. For 57 places, each photo has an unclear license, or a permission that is not
  ours. The repository and the deploy are public, so these places show a photo of the same type, with a
  note that it is an illustration. A unit test compares each photo with the list and its license.
