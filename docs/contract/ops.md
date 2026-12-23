# `/v1/ops`: logs, traces, dashboard and alerts, contract version 1

AI Travel Planner API · CSC13114 · 23KTPM1 · written on 22 Dec 2026

This file is the specification of the ops endpoints. The tests in `apps/api/test/contract/` test the
server against it. If the code and this file disagree, the code is wrong.

The ops endpoints let the team and the PA#5 markers see what the agent does on every run. The web
page `/ops` shows them. Every endpoint is read-only.

## 1. Conventions

Sections 1 and 2 of [`get-places.md`](get-places.md) and of [`auth.md`](auth.md) apply here too: ids,
JSON bodies, problem details and `Cache-Control: no-store`. Times are UTC instants with a `Z`. The
web page shows them in Asia/Ho_Chi_Minh.

## 2. Access

| Caller                               | Answer                |
| ------------------------------------ | --------------------- |
| no session, or a session not valid   | `401 unauthenticated` |
| a `traveler` or a `business` account | `403 forbidden`       |
| an `admin` account                   | the answer below      |

The server makes the access check before it reads a query parameter. A method other than `GET` gets
`405 method-not-allowed` with `Allow: GET`.

## 3. Log lines

Each event of the API is one log line. The server writes it as one JSON text on stdout, and stores
the same line for `GET /v1/ops/logs`.

| Field     | Rule                                                                     |
| --------- | ------------------------------------------------------------------------ |
| `time`    | the instant of the event                                                 |
| `level`   | `info`, `warn` or `error`                                                |
| `service` | `ai-travel-planner-api`                                                  |
| `event`   | the name of the event, for example `plan.requested` or `run.finished`    |
| `planId`  | the plan of the event, or `null`                                         |
| `runId`   | the run of the event, or `null`                                          |
| `message` | one sentence for a person                                                |
| `attrs`   | counts, durations, ids and codes. In the stdout line, they are top level |

A log line never holds a prompt, the model key, a person's name or an email address. The server
replaces any text that looks like an email address with `[email]` before it writes the line.

The events of a plan, in order:

| Event                   | When                                                                         |
| ----------------------- | ---------------------------------------------------------------------------- |
| `plan.requested`        | the creator opened the request: the server starts to answer `POST .../plans` |
| `run.finished`          | an agent phase or a Save ended. `attrs` repeats the summary of the run       |
| `plan.proposed`         | the agent proposed the places                                                |
| `plan.places_confirmed` | the creator accepted the places                                              |
| `plan.draft_ready`      | the agent returned the draft schedule                                        |
| `plan.edited`           | the creator changed the draft by hand                                        |
| `plan.saved`            | the Save passed. `attrs.openToSaveMs` is the time from `plan.requested`      |
| `plan.group_edited`     | a member changed the saved schedule. `attrs.revision` is the new revision    |
| `plan.edit_conflict`    | an edit from an old revision was refused with `409 edit-conflict`            |
| `report.created`        | a member reported a problem on a stop ([`reports.md`](reports.md))           |
| `alert.fired`           | the SLO alert fired (section 7)                                              |

`GET /v1/ops/logs?id=<id>` answers `{ "id": "<id>", "lines": [...] }`: every line whose `planId` or
`runId` is the id, oldest first, at most 1000. An id with no line gives an empty list. A missing id,
or an id over 200 characters, gives `400 validation` on the parameter `id`.

## 4. Runs and traces

A run is one request that the user waits for: the phase `propose_places`, the phase
`build_schedule`, or a `save`. A plan has one run for each phase and one for each Save.

| Field                         | Rule                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `runId`                       | `<planId>.propose.<8 hex>`, `<planId>.build.<8 hex>` or `<planId>.save.<8 hex>` |
| `planId`                      | the plan                                                                        |
| `phase`                       | `propose_places`, `build_schedule` or `save`                                    |
| `mode`                        | `agent`, or `manual` for a plan that a person built                             |
| `startedAt`                   | the instant that the run started                                                |
| `durationMs`                  | the time of the whole run                                                       |
| `model`                       | the model id, or `null` for a Save                                              |
| `outcome`                     | `ok`, `limit` (a limit of the agent stopped it) or `error`                      |
| `errorCode`                   | the code of the error, for example `timeout` or `plan-invalid`, or `null`       |
| `limitReached`                | `tool_calls`, `timeout`, `repair_rounds` or `null`                              |
| `toolCalls`                   | the number of tool calls                                                        |
| `toolCallsOk`                 | the tool calls whose arguments had the right structure and that answered        |
| `repairRounds`                | the repair rounds of the run                                                    |
| `blockedViolations`           | the problems that the validator or the schema check blocked                     |
| `inputTokens`, `outputTokens` | the tokens of all model calls of the run                                        |
| `costUsd`                     | the cost of the model calls in US dollars                                       |
| `steps`                       | the steps, in order (below)                                                     |

A step is `{ kind, name, startedAt, durationMs, ok, detail }`:

| `kind`      | `name`                   | `detail`                                                                                 |
| ----------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `model`     | the model id             | `inputTokens`, `outputTokens`, `costUsd` and `costSource`. If `ok` is false: `errorCode` |
| `tool`      | the tool name            | `summary`: the short result of the tool                                                  |
| `repair`    | `repair 1` or `repair 2` | `round`, and `summary`: the problem that it repairs                                      |
| `validator` | `validate_plan`          | `violations`, and `rules`: the rules that failed                                         |

If the provider reported the cost of the call, `costSource` is `provider`. If not, the server
computes the cost from the price table of `model-client.ts`, and `costSource` is `price-table`.

`GET /v1/ops/plans/{planId}/trace` answers `{ "planId": "...", "runs": [...] }`, the runs of the plan
with their steps, oldest first. A plan with no run gives `404 not-found`.

`GET /v1/ops/runs?hours=24` answers `{ "runs": [...] }`: the runs that started in the last `hours`
hours, newest first, at most 200. In this list, `steps` is the number of steps.

## 5. Dashboard

`GET /v1/ops/dashboard?hours=24` answers the numbers of the runs that started in the last `hours`
hours. `hours` is a whole number from 1 to 720. The default is 24. Another value gives
`400 validation` on the parameter `hours`.

| Field               | Rule                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| `window`            | `from`, `to` and `hours`                                                                                      |
| `plansPerHour`      | one item for each hour of the window, in city time: `hour` and `plans`, the plans that started in that hour   |
| `planTimeMs`        | `count`, `p50` and `p90` of the agent time of a plan: its two phases together, for each plan with both phases |
| `requestTimeMs`     | `count`, `p50` and `p90` of each agent phase on its own                                                       |
| `toolCalls`         | `total`, `correctStructure` and `share`                                                                       |
| `repairRounds`      | `total`, `runsWithRepair` and `agentRuns`                                                                     |
| `violationsBlocked` | `byAgent` (inside the agent runs) and `atSave` (refused Saves)                                                |
| `limitStops`        | the runs that the 12-call limit, the 90-second limit or the repair limit stopped                              |
| `modelErrors`       | `total`, `timeouts` and `byCode`: the failed model calls                                                      |
| `spend`             | `windowUsd`, `totalUsd` (all runs ever), `capUsd`, `shareOfCap` and `perPlanUsd`                              |
| `slo`               | the objective of section 7, and `lastHour`: `good`, `total` and `ratio`                                       |
| `saves`             | `agent`, `manual` and `rejected`                                                                              |

A percentile is the nearest rank: the smallest value that at least p% of the values do not pass. A
value with no data is `null`. `capUsd` is the setting `MODEL_SPEND_CAP_USD`, or `null`.

## 6. Alerts

`GET /v1/ops/alerts` answers `{ "slo": {...}, "alerts": [...] }`: the objective and the alert
history, newest first, at most 100. An alert has the fields `id`, `rule`, `firedAt`, `resolvedAt`,
`observed`, `threshold`, `windowRuns`, `notified` and `message`. If the server sent the email,
`notified` is true.

## 7. The objective and its alert

The objective `plan-latency-60s`: 90% of the agent requests of the last 60 minutes return a result
to the user within 60 seconds. If the outcome of a request is not `error` and its `durationMs` is at
most 60000, the request is good. A Save is not an agent request.

After each agent run, the server counts the agent requests of the last 60 minutes. With fewer than
3, nothing changes. If the share of good requests is under 90% and no alert of the rule is open,
the alert fires. The server stores it and writes the log line `alert.fired`. If the share is 90% or
more and an alert is open, the server resolves it and writes `alert.resolved`.

If `ALERT_EMAIL_TO` is present, the server also sends an email to that address:

- With `RESEND_API_KEY`, it sends through the Resend API over HTTPS. The sender is
  `PASSWORD_RESET_FROM`, or `onboarding@resend.dev` without it.
- Without `RESEND_API_KEY`, it sends through Gmail SMTP with `GMAIL_USER` and
  `GMAIL_APP_PASSWORD`. A free Render service blocks SMTP, so Gmail works on other hosts only.

After the email, the server writes `alert.notified`. If the provider refuses the email, the server
writes `alert.notify_failed`, and the alert stays in the history with `notified` false.
