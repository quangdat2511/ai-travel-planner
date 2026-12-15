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
- **Cost of one CI run:** `upstage/solar-mini-4-5` on OpenRouter is priced at US\$0.01 per 1M input
  tokens and US\$0.04 per 1M output tokens (cache read US\$0.001 per 1M). One full CI run
  (12 dev + 3 team = 15 requests, ~288k total tokens in run `#49489263114`) costs roughly
  **US\$0.004**. Final three-run variance and post-#53 cost (after expanding
  `eval/team-requests.jsonl` to ≥10 requests) will be recorded in Issue #55.

## Promotional posts and the planning agent

The application has no promotional-post feature or post data source wired into the planning
agent. Place search reads the checked place catalog, and menu and travel lookups use the place
dataset. The remaining tools provide session-scoped interests and visit history, weather, cost
calculation, and validation. The agent has no post or feed reader.

The fake-model test in [agent-loop.test.ts](apps/api/test/unit/agent-loop.test.ts) checks the
complete set of tools exposed during schedule generation. It attempts to call a promotional-post
reader and expects an `unknown_tool` response. In the same turn, a place search returns a known
place from the checked dataset.
