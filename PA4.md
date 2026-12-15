# PA4

## The eval gates CI

- **Workflow & required check:** The `eval` job in [`.github/workflows/ci.yml`](.github/workflows/ci.yml)
  was added in PR [#64](https://github.com/quangdat2511/ai-travel-planner/pull/64) and added to
  ruleset `CI-rule` as a required status check on `main` (alongside `lint`, `format:check`,
  `typecheck`, `test`, `test:contract`, and `secrets`, with strict up-to-date branch enforcement).
- **Live model inside CI:** The job verifies `travel-eval/data` integrity
  (`node travel-eval/eval.mjs --data travel-eval/data --check-data`), runs `npm run eval:agent`
  with the live OpenRouter model (`upstage/solar-mini-4-5`) using `secrets.OPENROUTER_API_KEY`,
  writes `plans.jsonl` and `tool-log.jsonl` into `${RUNNER_TEMP}` (never reading committed `runs/`),
  and scores both `travel-eval/dev-set/requests.jsonl` (all 12 dev requests) and
  `eval/team-requests.jsonl` with the unmodified `travel-eval/eval.mjs`. There is no
  `continue-on-error`, `|| true`, or ignored exit code.
- **Model host for the held-out run:** `https://openrouter.ai/api/v1` (OpenRouter).
- **Blocked pull request and fixing commit:**
  - **PR:** [#67](https://github.com/quangdat2511/ai-travel-planner/pull/67)
  - **Red run (merge blocked):** Commit `d4f7f94` → CI run
    [#49488213686](https://github.com/quangdat2511/ai-travel-planner/actions/runs/49488213686).
    The `eval` job failed (`FAIL (1 plan(s) with violations: EMPTY_DAY x2)` on `d04` after hitting
    the 12-tool-call limit), and `CI-rule` blocked the merge (`mergeStateStatus: BLOCKED`).
  - **Fixing commit (agent fix only):** Commit `3e058cb`
    (`fix: pair tool_calls with tool responses on 12-call limit recovery`) fixed
    `apps/api/src/eval/runner.ts` so `assistant.toolCalls` only includes executed calls before
    post-limit recovery (preventing OpenRouter HTTP 400 on unanswered `tool_call_id`s) and added a
    regression unit test in `apps/api/test/unit/eval-runner.test.ts`. Neither `eval.mjs`, the data,
    nor any validator rule was changed.
  - **Green run:** CI run
    [#49489263114](https://github.com/quangdat2511/ai-travel-planner/actions/runs/49489263114)
    passed all 7 checks (`eval` in 1m54s: dev set 12/12 valid, 100% tool structure 105/105,
    p90 9.2 s; team requests 3/3 valid, 100% tool structure 29/29, p90 8.2 s).
- **Cost of one CI run:** About **US\$0.0048** (range **US\$0.0043–US\$0.0054**) for the full
  22-request suite (12 dev + 10 team requests) on `upstage/solar-mini-4-5`; full token counts and
  calculation are below.

### Three repeated dev-set runs (same commit)

- **Commit:** `c3e1b91` (same agent, tools, and validator as `main` at `5de8df5`, plus input/output
  token breakdown logging in `apps/api/src/eval/cli.ts`).
- **Environment:** Local Linux workstation (Node `v22.15.1`) running `npm run eval:agent` against
  the same CI model and endpoint (`upstage/solar-mini-4-5` via `https://openrouter.ai/api/v1`,
  `OPENROUTER_MODE=api`, no provider override or reasoning effort) on all 12 requests in
  `travel-eval/dev-set/requests.jsonl` with `travel-eval/data`, scored by unmodified
  `travel-eval/eval.mjs`.

| Run   | Valid plans  | Violations | Tool calls (correct structure) | p90    | Slowest plan | Input tokens | Output tokens | Total tokens |
| ----- | ------------ | ---------- | ------------------------------ | ------ | ------------ | ------------ | ------------- | ------------ |
| Run 1 | 12/12 (PASS) | 0          | 100.0% (112/112)               | 15.5 s | 17.3 s       | 293,449      | 8,832         | 302,281      |
| Run 2 | 12/12 (PASS) | 0          | 100.0% (100/100)               | 15.0 s | 15.5 s       | 215,418      | 7,022         | 222,440      |
| Run 3 | 12/12 (PASS) | 0          | 100.0% (91/91)                 | 13.9 s | 21.9 s       | 192,416      | 5,937         | 198,353      |

- **Requests changing between pass and fail across the three runs:** **0** (all 12 requests
  `d01`–`d12` passed with 0 violations in all three runs).
- **Tool-call structure rate (lowest to highest):** **100.0%** (91/91 in Run 3) to **100.0%**
  (112/112 in Run 1).
- **p90 latency (lowest to highest):** **13.9 s** (Run 3) to **15.5 s** (Run 1) — well below the
  60 s target.

### Cost of one CI run

- **Model and OpenRouter pricing:** `upstage/solar-mini-4-5` on OpenRouter is priced at
  **US\$0.01 per 1M input tokens** and **US\$0.04 per 1M output tokens** (cache reads are
  US\$0.001 per 1M; pricing all input tokens at the full uncached US\$0.01 rate gives an upper
  bound).
- **Measured real token usage on `c3e1b91` (22 requests = 12 dev + 10 team):**
  - **Dev set (12 requests, mean of Runs 1–3):**
    `233,761` input tokens (`(293,449 + 215,418 + 192,416) / 3`) and `7,264` output tokens
    (`(8,832 + 7,022 + 5,937) / 3`) = `241,025` total tokens →
    `(233,761 / 1,000,000) × US$0.01 + (7,264 / 1,000,000) × US$0.04 = US$0.002338 + US$0.000291 = US$0.002628`
    (range US\$0.002162 in Run 3 to US\$0.003288 in Run 1).
  - **Team requests (`eval/team-requests.jsonl`, 10 requests, 10/10 PASS, 100.0% tool structure
    88/88, p90 12.2 s):** `189,116` input tokens and `5,789` output tokens = `194,905` total
    tokens →
    `(189,116 / 1,000,000) × US$0.01 + (5,789 / 1,000,000) × US$0.04 = US$0.001891 + US$0.000232 = US$0.002123`.
- **Total for one full CI `eval` run (22 requests):**
  - Input: `233,761 + 189,116 = 422,877` tokens → `422,877 / 1,000,000 × US$0.01 = US$0.004229`
  - Output: `7,264 + 5,789 = 13,053` tokens → `13,053 / 1,000,000 × US$0.04 = US$0.000522`
  - **Total:** `US$0.004229 + US$0.000522 =` **US\$0.004751** (**~US\$0.0048** per CI run; range
    **US\$0.0043–US\$0.0054** across the dev-set runs).
- **CI cross-check:** GitHub Actions CI run
  [#49495447441](https://github.com/quangdat2511/ai-travel-planner/actions/runs/49495447441) on
  `5de8df5` ran the same 22 requests (12 dev + 10 team) and consumed `266,370 + 171,417 = 437,787`
  total tokens (within 0.4% of the `435,930`-token mean above).

## Promotional posts and the planning agent

The application has no promotional-post feature or post data source wired into the planning
agent. Place search reads the checked place catalog, and menu and travel lookups use the place
dataset. The remaining tools provide session-scoped interests and visit history, weather, cost
calculation, and validation. The agent has no post or feed reader.

The fake-model test in [agent-loop.test.ts](apps/api/test/unit/agent-loop.test.ts) checks the
complete set of tools exposed during schedule generation. It attempts to call a promotional-post
reader and expects an `unknown_tool` response. In the same turn, a place search returns a known
place from the checked dataset.

## Where we stop it

**Who bears the cost of a bad plan?** The member with the lowest cap has the least room for
unexpected spending. In our team eval case `t01`, the three travelers' schedule cost 40,000 VND
each (120,000 VND in total), with a lowest cap of 150,000 VND and a 700,000 VND group budget. In the
Save contract test, a member's manual edit adds an 80,000 VND meal against a 50,000 VND cap. If
the group followed that draft, the member would spend 30,000 VND more than they agreed to. A
closed venue or an unrealistic travel gap would also cost the travelers time.
[Team requests](eval/team-requests.jsonl) · [Team eval report](runs/team/report.txt)

**How do we detect a bad plan?** The backend checks that places and menu items exist, stops fit
opening hours, travel fits the gaps, spending fits the member and group limits, and outdoor stops
avoid hours with rain probability above 60% in the forecast. Our committed dev and team evals
found zero violations across 12 and 3 plans respectively. In the HTTP contract suite, Save refuses
six deliberate invalid submissions covering V1–V5. It also refuses the separately edited
80,000 VND draft with V4 when the user sends Save without a replacement schedule. A separate
case refuses Save with V5 when the latest forecast rises from 15% to 80% for an outdoor stop.
The second member still cannot see the draft after either refusal.
[Dev eval report](runs/dev/report.txt) · [Team eval report](runs/team/report.txt) ·
[Contract tests](apps/api/test/contract/plans.contract.test.ts)

For a lowest-cap violation, the V4 response identifies the affected member by UUID and gives
the amount, the cap, and the schedule field that failed. The member's name and email stay private.
[Deployment baseline for the PA4 checks](https://github.com/quangdat2511/ai-travel-planner/issues/60#issuecomment-7726707177)

**Where do we intervene?** At the place list, the creator can pin or remove places before the
agent builds any schedule. At Save, the creator has the full itinerary and spending breakdown,
including their own edits. The backend revalidates that schedule against the group's current caps
and the latest forecast, then shares it only after Save succeeds. If a draft changes during Save,
the creator reviews it again before sharing. Requiring approval for every tool call would interrupt
read-only lookups and calculations without giving the member a decision about the trip. Approval
at each stop would fragment the review because travel gaps and total spending depend on multiple
stops.
[Plan API contract](docs/contract/plans.md)
