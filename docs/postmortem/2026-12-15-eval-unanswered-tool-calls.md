# Post-mortem: the eval gate went red on unanswered tool calls

This was a real event in CI on 15 Dec 2026. Nobody injected it. All times are Asia/Ho_Chi_Minh
(UTC+7). The CI log shows UTC, so each entry gives both times where they differ.

## 1. Summary

On 15 Dec 2026 at 14:29:56, the required `eval` check of pull request #67 failed. Dev request `d04`
got an empty plan for both days. The eval runner kept the model's tool calls in the conversation
after it stopped at the 12-call limit, but it never answered them. The new CI model refused that
conversation. Commit `3e058cb` sends only the calls that ran, and the gate was green 7 minutes later.

## 2. Impact

- Who: the three members of the team, through CI. No user of the deploy and no group was affected.
  The eval plans exist only inside the CI job. They are never saved to a group.
- How many: 1 request of 12 in the dev set (`d04`), in 1 CI run (`49488213686`).
- How long: the merge of PR #67 waited 23 minutes 41 seconds, from the red run (14:27:58) to the
  merge (14:51:39). The fault itself was in the code for 3 days, from 12 Dec 11:23 to 15 Dec 14:34.
- A group never saw a wrong schedule. The gate did what it is for: it blocked the merge.
- The same fault was also in the agent of the deploy (`apps/api/src/plans/agent.ts`), until
  22 Dec 2026. There, a failed recovery call does not reach the user: the agent falls back to a safe
  draft. Section 7 has the fix.

## 3. Timeline

| Time (UTC+7)    | What happened                                                                                                                                      | Evidence                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12 Dec 11:23:30 | The eval runner arrives. Its loop adds all tool calls of a model reply to the conversation before it runs them.                                    | commit [`283299a`](https://github.com/quangdat2511/ai-travel-planner/commit/283299a8449684770eb7f856a9463c0157e58717), `apps/api/src/eval/runner.ts` line 255 at `3e058cb^` |
| 15 Dec 14:27:50 | Khai switches the CI eval model to `upstage/solar-mini-4-5`.                                                                                       | commit [`d4f7f94`](https://github.com/quangdat2511/ai-travel-planner/commit/d4f7f94d12717386c364d9376ab6b42029313ad3)                                                       |
| 15 Dec 14:27:55 | Pull request #67 opens.                                                                                                                            | [PR #67](https://github.com/quangdat2511/ai-travel-planner/pull/67), `createdAt` 07:27:55Z                                                                                  |
| 15 Dec 14:27:58 | CI run 49488213686 starts on `d4f7f94`.                                                                                                            | [run 49488213686](https://github.com/quangdat2511/ai-travel-planner/actions/runs/49488213686), `createdAt` 07:27:58Z                                                        |
| 15 Dec 14:28:51 | First sign: `d04: INVALID(2) · 0 stop(s) · 12 tool call(s) · 9.8s`.                                                                                | eval job log, line at `2026-12-15T07:28:51.6136069Z`                                                                                                                        |
| 15 Dec 14:29:56 | The gate fails: `d04 [EMPTY_DAY] 0 stop(s) on 2026-12-19` and `on 2026-12-20`, then `FAIL (1 plan(s) with violations: EMPTY_DAY x2)`, exit code 1. | eval job log, lines at `2026-12-15T07:29:56.5828415Z` to `07:29:56.5867493Z`                                                                                                |
| 15 Dec 14:29:58 | The run ends red. Ruleset `CI-rule` blocks the merge, because `eval` is a required check.                                                          | run 49488213686, `updatedAt` 07:29:58Z, conclusion `failure`                                                                                                                |
| 15 Dec 14:34:48 | Khai pushes the fix and a unit test.                                                                                                               | commit [`3e058cb`](https://github.com/quangdat2511/ai-travel-planner/commit/3e058cbe8ab24bd873d019e0a9dc9ec5415a931e)                                                       |
| 15 Dec 14:34:56 | CI run 49489263114 starts on `3e058cb`.                                                                                                            | [run 49489263114](https://github.com/quangdat2511/ai-travel-planner/actions/runs/49489263114), `createdAt` 07:34:56Z                                                        |
| 15 Dec 14:36:54 | Resolved: the run is green, all seven checks pass, `d04` included.                                                                                 | run 49489263114, `updatedAt` 07:36:54Z, conclusion `success`                                                                                                                |
| 15 Dec 14:51:39 | PR #67 is merged with a merge commit.                                                                                                              | merge commit [`9112b5a`](https://github.com/quangdat2511/ai-travel-planner/commit/9112b5a4c1ede79d5ab1abe5f3c58d1a322eaec8), PR #67 `mergedAt` 07:51:39Z                    |

## 4. Detection

- How we found out: the required `eval` check of CI. Nobody had to look for it.
- How long after it started: 2 minutes 6 seconds after the trigger commit `d4f7f94` (14:27:50 to
  14:29:56). The fault itself was in the code for 3 days before that. The earlier CI model accepted
  the conversation, so no check saw it.
- Does the alert of criterion 3 catch it today? In CI, no: the alert watches the deploy, and the
  eval gate is the check there. On the deploy, the alert also stays quiet. The agent of the
  deploy catches a failed recovery call and returns its safe draft, so the request still returns
  within 60 seconds. What the deploy shows today is the trace: since PR #92, each model call is a
  step, and a refused call is a step with `ok: false` and `errorCode: http_error`. The dashboard
  counts it under "model errors" by code. The first check to fail today is a unit test: since PR #93,
  a test of the web agent fails when a kept tool call has no answer.

## 5. Root cause

1. Why was the plan of `d04` empty? The runner hit the 12-call limit, then asked the model for its
   best plan with no tools. That recovery call failed, and the runner returned an empty draft.
2. Why did the recovery call fail? The conversation held an assistant message with more tool calls
   than the runner ran. At the 12th call the loop stopped, so some `tool_call_id`s had no `tool`
   message. An OpenAI-compatible endpoint refuses that with HTTP 400. Line 255 of
   `apps/api/src/eval/runner.ts` at `3e058cb^` pushed `toolCalls: response.toolCalls` before the
   loop over the calls.
3. Why did it pass for 3 days? `d04` makes many calls in one reply, and only a reply that crosses
   the 12th call leaves calls without an answer. The model before `d4f7f94` and its provider
   accepted the unanswered ids. `upstage/solar-mini-4-5` on OpenRouter checks that each tool call
   has its answer.
4. Why did no unit test catch it? `FakeModelClient` accepts any list of messages. No test checked
   that each tool call in the conversation has a `tool` message. The only check that used a strict
   provider was the live eval.
5. Why was the same fault in the deploy? The web agent (`apps/api/src/plans/agent.ts`) and the eval
   runner have two copies of the same loop. The fix of `3e058cb` changed only the eval runner.

The run log does not show the text of the HTTP 400. The runner caught the error and kept only the
empty draft. The unit test of `3e058cb` shows the mechanism. On 22 Dec 2026 we ran it on the runner
of `3e058cb^`, and it failed: `expected [ 'c1', 'c2', 'c3', 'c4', 'c5', …(9) ] to have a length of
12 but got 14`. The recovery messages held 14 tool calls and 12 answers. On `3e058cb` it passes.

## 6. Fix

- Commit [`3e058cb`](https://github.com/quangdat2511/ai-travel-planner/commit/3e058cbe8ab24bd873d019e0a9dc9ec5415a931e)
  in [PR #67](https://github.com/quangdat2511/ai-travel-planner/pull/67). The runner keeps the
  calls that it ran in a list. Then it pushes the assistant message with only those calls, and
  their answers after it.
- The check that it worked: the unit test
  `never leaves unanswered tool_calls in recovery messages after hitting 12-call limit` in
  `apps/api/test/unit/eval-runner.test.ts`, and CI run
  [49489263114](https://github.com/quangdat2511/ai-travel-planner/actions/runs/49489263114), green
  with the same model and the same 12 dev requests.

## 7. Follow-up

| Action                                                                                                                       | Owner              | Status                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------- |
| A unit test that every tool call in the recovery messages of the eval runner has its answer                                  | Ho Van Khai        | done, in `3e058cb`                                                                     |
| The same fix in the web agent, with a test that fails on the old loop (detection: a test)                                    | Ngo Tran Quang Dat | done, [PR #93](https://github.com/quangdat2511/ai-travel-planner/pull/93) (`7e88bc0`)  |
| Each model call as a step of the trace, with its error code, and model errors by code on the dashboard (detection: a metric) | Ngo Tran Quang Dat | done, [PR #92](https://github.com/quangdat2511/ai-travel-planner/pull/92)              |
| One loop for the eval runner and the web agent, so that a fix lands in both                                                  | Ho Van Khai        | not started. After PA#5, because it changes the agent and the eval in one pull request |
