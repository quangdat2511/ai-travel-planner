# Self-assessment — PA#6 — 23127059-23127341-23127378

Team total we claim: **100 / 100** (build 60 + workflow 40)

Repository: <https://github.com/quangdat2511/ai-travel-planner>. App:
<https://ai-travel-planner-l9kk.onrender.com>. All times are UTC+7.

## 1. Who did what

| Student ID | Full name          | Share (%) | What this member did (commits, files, log entries)                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 23127059   | Ho Van Khai        | **TODO**  | The model client (PR #33), the seven tools (PR #34), the agent loop and its three limits (PR #35), the agent command (PR #36), OpenRouter and the session cookie (PR #44). The `eval` job in CI (PR #64) and the fix of the 12-call limit (PR #67). Posts, ads, likes and comments (PR #105). Forecast cache (PR #141), proxy and `Vary` headers (PR #142), drag and drop (PR #143)                                                      |
| 23127341   | Ngo Tran Quang Dat | **TODO**  | The harness and the contract of `GET /v1/places` (PR #1), the shared dataset (PR #23), Postgres (PR #24), accounts (PR #25), groups and caps (PR #27), the deploy (PR #29). The red-team reports (PR #65, #76, #78). Logs, traces, dashboard and SLO (PR #92), manual mode (PR #94), the post-mortem (PR #95), editing together (PR #96), stop reports (PR #97). End-to-end tests (PR #146) and photos (PR #147)                         |
| 23127378   | Nguyen Gia Huy     | **TODO**  | The web app (PR #21, #31, #32, #42), the cost and the five validator rules (PR #28), trips, the two confirmations and Save (PR #30). Passwords (PR #51). The guardrail tests (PR #66), the human gate tests (PR #68), the injection cases (PR #70). Companions (PR #101), your places and reviews (PR #102). The 20 runs by hand of manual mode against the agent (PR #109). Fixes before the demo (PR #121 to #123, #138 to #140, #144) |

Total: 100. Every member has read this file and agrees with it.

## 2. The final build — 60

We demo a commit of `main` that is newer than `pa5`. The last column names the end-to-end test of each
feature in `e2e/tests/` (`npm run test:e2e`, CI job `e2e`). These tests use a fake model. The live model
runs in the CI job `eval` and on the deploy.

| #   | Feature                              | Max    | Points | Test                                  |
| --- | ------------------------------------ | ------ | ------ | ------------------------------------- |
| F1  | Places: search and detail            | 4      | 4      | `f01-places.spec.ts`                  |
| F2  | Accounts, profile and your places    | 5      | 5      | `f02-account-and-your-places.spec.ts` |
| F3  | Groups and caps                      | 5      | 5      | `f03-groups-and-caps.spec.ts`         |
| F4  | The agent, through the seven tools   | 8      | 8      | `f04-agent.spec.ts`                   |
| F5  | The two confirmations and Save       | 7      | 7      | `f05-confirmations-and-save.spec.ts`  |
| F6  | The validator in the backend         | 7      | 7      | `f06-validator.spec.ts`               |
| F7  | Manual mode                          | 4      | 4      | `f07-manual-mode.spec.ts`             |
| F8  | Editing a schedule together          | 5      | 5      | `f08-editing-together.spec.ts`        |
| F9  | Problem reports, run logs and traces | 6      | 6      | `f09-reports-logs-traces.spec.ts`     |
| F10 | Posts and travel companions          | 3      | 3      | `f10-posts-and-companions.spec.ts`    |
| F11 | The agent command and the eval gate  | 6      | 6      | `f11-agent-command.spec.ts`           |
|     | **Build total**                      | **60** | **60** |                                       |

The product owners cut no part (`PA5.md`, "Scope").

## 3. Our LLM workflow — 40

### W1. One real change, through the whole workflow — 16

The change we present: editing a saved schedule together (F8), issue #82 and PR #96, 22 Dec 2026.
Commits: `9b6cad1` (contract), `bbfeaef` (API), `dbf59e1` (web).

| #    | What we show                                        | Max | Points | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---- | --------------------------------------------------- | --- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1.1 | The brief we gave the assistant                     | 4   | 4      | Issue #82, written at 11:31 on 22 Dec, before the first commit (12:54). Goal: each edit sends its `revision`, an old one gets 409 with the new version, and nobody loses a change in silence. Constraints: one pull request for each part, a test before or with its code, and the rules of `CLAUDE.md`, such as "Never edit a test, the eval data, the contract or a validator rule to make a check pass". Done: CI is green      |
| W1.2 | The commit before the handoff                       | 2   | 2      | `5f7e3db`, the merge of PR #95. `git diff 5f7e3db dbf59e1` shows only this change                                                                                                                                                                                                                                                                                                                                                  |
| W1.3 | The check that ran after the change, and its result | 4   | 4      | CI run 50989453450 on `dbf59e1`. Attempt 1: `eval` red on `d11`. Attempt 2, with no change to the code: green. The comments of PR #96 record both. The contract tests send two edits at once and expect one 200 and one 409                                                                                                                                                                                                        |
| W1.4 | What we changed or rejected, and why                | 4   | 4      | Rejected: a merge of two edits on the server, because the merged stops can break V1 to V5. Changed: the route check and the repository check hid each other in the tests, so `bbfeaef` has repository tests that go red when one check is deleted. Changed later: the editor kept its old React key `updatedAt`, which has no milliseconds, so it could show the old version after a conflict. `67e54e4` (PR #138) uses `revision` |
| W1.5 | The `AI-LOG.md` entry for this change               | 2   | 2      | `AI-LOG.md`, PA#5: the two entries "PR #96" under Changed, and "A merge of two edits on the server" under Rejected. PA#6, Changed: the entry "PR #138"                                                                                                                                                                                                                                                                             |

### W2. Checks that catch the assistant — 12

| #    | What we show                                                    | Max | Points | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------- | --- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W2.1 | The test run of the commit we demo, green                       | 4   | 4      | The CI run of the demo commit on `main`: `e2e` and `eval` included. **TODO: the run id of the demo commit** (for `b9c1a8f` it is 52707900392)                                                                                                                                                                                                                                                                                    |
| W2.2 | One time a check went red because of the assistant, and the fix | 4   | 4      | PR #67, 15 Dec: the `eval` gate went red on `d4f7f94` (run 49488213686), and the ruleset blocked the merge. The agent loop kept tool calls that it did not run. Fix `3e058cb`, green in run 49489263114. The post-mortem in `docs/postmortem/` tells the whole story                                                                                                                                                             |
| W2.3 | How we stop the assistant editing the tests to make them pass   | 4   | 4      | The rule in `CLAUDE.md`, "Never edit a test...", and since 30 Dec a check for it: the CI job `test-edits` (PR #148, `scripts/test-edits.mjs`). If a pull request changes an old test or switches it off, the commit must say why, or the job goes red. `npm run test:edits -- da765e5^1 da765e5^2` shows it red on PR #96. For the data, `dataset.test.ts` compares the SHA-256, and the `eval` job runs `eval.mjs --check-data` |

### W3. Our instructions to the assistant — 6

| #    | What we show                                         | Max | Points | Evidence                                                                                                                                                                                                                            |
| ---- | ---------------------------------------------------- | --- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W3.1 | Our instructions file, specific to this project      | 2   | 2      | `CLAUDE.md`: stack, commands, conventions, and a Never list about money, caps, Save and the model key                                                                                                                               |
| W3.2 | A change to that file after an incident              | 2   | 2      | `01dcb9a` (23 Nov): "Never write an assertion that cannot fail", after lint refused a test line that was always true (`AI-LOG.md`, C3), and "Change files with the editor tool", after a script wrote CRLF line endings (C4)        |
| W3.3 | One line in that file that prevented a later mistake | 2   | 2      | "Never write a test that passes with its check deleted" (`e14348d`, 15 Dec). Because of this line, we found two tests that hid each other in PR #96 (22 Dec), and three weak end-to-end tests in PR #146 (30 Dec), before the merge |

### W4. Decisions we kept for ourselves — 6

| #    | What we show                                    | Max | Points | Evidence                                                                                                                                                                                                                                                   |
| ---- | ----------------------------------------------- | --- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W4.1 | Real Changed / Rejected lines, matching commits | 2   | 2      | `AI-LOG.md`, PA#5, "PR #92": several alerts fired for one fall, fixed in `6fd4cf6`. "PR #93": 13 tool calls and 12 answers, `fae6ac0`                                                                                                                      |
| W4.2 | One human gate, and who approved it             | 2   | 2      | Secrets and the merge rules. `.claude/settings.json` denies the assistant `gh secret`, a push to main and `.env`. Ngo Tran Quang Dat added the repository secret, the Render variables and the required checks by hand (`AI-LOG.md`, PA#4 and PA#5, Tools) |
| W4.3 | One task we chose not to give the assistant     | 2   | 2      | The 20 timed runs of manual mode against the agent. A script made the first numbers (PR #107, median 0.20). We rejected them, because the question is how long a person needs. Nguyen Gia Huy did all runs by hand (`26869bc`, PR #109, median 0.53)       |

| Part                   | Max     | Points  |
| ---------------------- | ------- | ------- |
| Build total            | 60      | 60      |
| Workflow total (W1–W4) | 40      | 40      |
| **Team total**         | **100** | **100** |

## 4. What does not work yet

- The agent needs 0.53 of the time of a person (median of 10 requests). The target is 0.5.
- 57 of the 150 places have no photo with an open license. Their page shows a photo of another place of
  the same type, and says so.
- In editing together, "Hủy thay đổi" leaves the old error on the screen, and the conflict message can show
  the id of a place that the other member just added (issue #136). No change is lost.
- The live model does not give the same answer each time. The `eval` job was off from 28 to 30 Dec 2026,
  because it went red at random and OpenRouter refused the key for a time.
- The alert of 22 Dec 2026 fired, but nobody saw it for about 23 hours, because no email address was set.
- The eval runner and the web agent have two copies of the agent loop.
