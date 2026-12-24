# Self-assessment: PA#5, final build and operations

Team: Ngo Tran Quang Dat (23127341), Ho Van Khai (23127059), Nguyen Gia Huy (23127378).

Repository: https://github.com/quangdat2511/ai-travel-planner, tag `pa5`. The self-assessments of
PA#2, PA#3 and PA#4 are in this file at the tags `pa2`, `pa3` and `pa4`.

| #   | Criterion                    | Max | Claimed | Evidence                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ---------------------------- | --- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A public deployment of `pa5` | 10  | 9       | <https://ai-travel-planner-l9kk.onrender.com>. `GET /v1/version` and the footer show the commit (PR #91, PR #99). `PA5.md` has the deploy, the configuration of each environment and the way back. An uptime monitor requests the app every 5 minutes, so the free service does not sleep. `ACCESS.md` in the zip has the member, business and admin accounts                                                 |
| 2   | The rest of the scope        | 25  | 22      | No part is cut. The table in `PA5.md`, "Scope", gives the pull request and the page of each part that PA#5 added: PR #94, #96, #97, #101, #102 and #105. Reviews need a check-in (`user-places` contract tests). An old revision gets `409 edit-conflict`, also seen on the deploy on 23 Dec. The agent reads the rain forecast and the public holidays with `get_weather` (`apps/api/src/plans/forecast.ts`) |
| 3   | Logs, metrics and traces     | 20  | 18      | `/ops` with the admin account: log lines by one id, the trace of a plan, the dashboard and the SLO (PR #92, `docs/contract/ops.md`). The alert fired for a real outage on 22 Dec at 14:57:14 (`PA5.md`, alert `1513068a`). A log line holds no prompt and no email address                                                                                                                                    |
| 4   | Agent against manual mode    | 15  | 13      | `docs/manual-vs-agent.md` (PR #109): 10 requests, 20 runs by hand by Nguyen Gia Huy on the deploy, with the raw log lines. The first mode alternates. The median ratio is 0.53, so we miss the target of one half. The agent lost on `r02` and `r04`. The times count from `plan.requested` since PR #108                                                                                                     |
| 5   | One incident post-mortem     | 20  | 18      | `docs/postmortem/2026-12-15-eval-unanswered-tool-calls.md` (PR #95): seven sections, and a commit, a CI run or a log line for each entry of the timeline. Fix `3e058cb` with a green run. The follow-ups in PR #92 and PR #93 are done                                                                                                                                                                        |
| 6   | `AI-LOG.md`                  | 10  | 8       | `AI-LOG.md`, part PA#5: the parts and tools, what the assistant got wrong and the check that caught it, the production model, and the measured cost of one plan (US$0.0028)                                                                                                                                                                                                                                   |
|     | Total                        | 100 | 88      |                                                                                                                                                                                                                                                                                                                                                                                                               |

## What we did not manage

- The agent does not reach the target of one half of the manual time. The median is 0.53. On short
  trips with one day, the two model phases and the two confirmations take most of the time.
- The first version of `docs/manual-vs-agent.md` (PR #107) came from a script, not from a person.
  We found it in the times of the log lines, and replaced all 20 runs with runs by hand (PR #109).
- Nguyen Gia Huy saw the 10 requests before the runs, and one person did all the runs.
- The alert of 22 Dec sent no notification, and nobody saw it for about 23 hours. The agent of the
  deploy did not work in that time.
- The eval runner and the web agent still have two copies of the agent loop. The post-mortem lists
  this follow-up as not started.
