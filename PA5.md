# PA#5: final build and operations

Team: Ngo Tran Quang Dat (23127341), Ho Van Khai (23127059), Nguyen Gia Huy (23127378).

Repository: <https://github.com/quangdat2511/ai-travel-planner>. The submitted commit has the tag
`pa5`.

## Public URL and version

- App: <https://ai-travel-planner-l9kk.onrender.com>
- Version endpoint: <https://ai-travel-planner-l9kk.onrender.com/v1/version>. It answers the
  commit that the deploy runs, as `commit` and `shortCommit`. The footer of every page shows the
  short commit. The contract is `docs/contract/version.md`.
- The accounts for each role are in `ACCESS.md`, in the zip only. It holds an admin, a business
  account, and two traveler accounts in one group for editing together.

On the free Render plan, the service stops after 15 minutes without a request. The first request
after that waits about one minute.

## How we deploy

The deploy is one Docker service on Render, built from the `Dockerfile`. It serves the API under
`/v1` and the web build on the same origin. The database is a Neon Postgres project.

1. Merge a pull request into main. Main is protected by seven required checks.
2. Render builds the image of the new main commit and starts it. The container applies the
   missing migrations, then starts the server.
3. Open `/v1/version` and make sure that it answers the commit of the merge.

If a migration fails, the new container stops, and Render keeps the previous deploy. The steps
for a new deploy from zero are in the README, section "Deploy".

## Where the configuration lives

| Environment   | Configuration                                                                 |
| ------------- | ----------------------------------------------------------------------------- |
| Deploy        | `render.yaml` for the service, and the Render dashboard for the secrets.      |
| CI            | `.github/workflows/ci.yml`, and the repository secret for the CI model key.   |
| Local machine | `.env`, which git ignores. `.env.example` lists every variable with no value. |

The server reads environment variables only in `apps/api/src/config.ts`. No key reaches the
browser code.

## How to go back to the previous release

At start, the server compares the database with its own migrations. It refuses to start if the
database has a migration that its code does not have. So if the bad release added a migration,
revert that migration first.

1. If the bad release added migrations, check out its commit on your machine. Set
   `DATABASE_URL` to the Neon connection string in your shell. Then run this command once for each
   migration that the release added:

   ```sh
   npm run migrate:down
   ```

   Each run reverts the newest migration with its down file. The down file drops the tables or
   columns of that migration, and their data.

2. In the Render dashboard, open the service, then the Events tab. Find the previous deploy with
   the status "Deploy live", and choose Rollback. Render starts that image again, with no new build.
3. Open `/v1/version`, and make sure that it answers the commit of the previous release.
4. On a branch, revert the bad merge with `git revert -m 1 <merge commit>`, and open a pull
   request. Without this step, the next merge deploys the bad change again.

A test applies the down file of each migration, so each step 1 command is tested.

## Scope and the parts that the product owners cut

No part is cut. The ten parts of section 4 of the brief are all in the deploy.
PA#3 and PA#4 delivered search, groups with caps and the agent. PA#5 added these parts:

| Part                | Pull request | Where to try it                                       |
| ------------------- | ------------ | ----------------------------------------------------- |
| 3. Your places      | PR #102      | "Địa điểm của bạn", and the reviews of a place        |
| 6. Both modes       | PR #94       | "Lập kế hoạch", choice "Tự lập lịch trình (thủ công)" |
| 7. Editing together | PR #96       | a saved plan, button "Sửa lịch trình cùng nhóm"       |
| 8. Report a problem | PR #97       | a stop of a plan, button "Báo lỗi điểm dừng"          |
| 9. Posts            | PR #105      | "Bài đăng". A business ad waits for the admin         |
| 10. Companions      | PR #101      | "Bạn đồng hành"                                       |

## Observability

- Logs, traces, dashboard and alerts: `/ops` on the deploy, with the admin account of `ACCESS.md`.
  It has six tabs: the dashboard, the runs, the trace of a plan, the log lines of an id, the SLO
  and its alerts, and the reports of a stop. The API is `GET /v1/ops/*`, and the contract is
  `docs/contract/ops.md`.
- Every event is also one JSON line on stdout, in the Logs tab of the Render service.
- A report of a problem on a stop keeps the run id of the run that built the schedule. The
  reports tab links each report to that run's log and to the trace of its plan
  (`docs/contract/reports.md`).

## The SLO and its alert

The objective `plan-latency-60s`: 90% of the agent requests of the last 60 minutes return a result
within 60 seconds. A request that ends in an error counts as a bad request. With fewer than 3
agent requests in the window, the alert does not change.

The alert fires when the share of good requests falls under 90%. The server stores the alert and
writes the log line `alert.fired`. When the share is 90% or more again, the server resolves the
alert and writes `alert.resolved`. The history is in the SLO tab of `/ops`.

With `ALERT_EMAIL_TO` and `RESEND_API_KEY`, the server also sends an email through the Resend API.
The history shows for each alert if the email was sent. Gmail SMTP does not work on the deploy,
because a free Render service blocks it.

### The alert fired on the deploy

The alert fired for a real outage on 22 Dec 2026 at 14:57:14 (UTC+7), or `07:57:14.590Z` in the log.
Its id is `1513068a-0eca-4447-89a3-7f28635002bf`, and it is in the SLO tab of `/ops`.

| Time (UTC+7)        | What the logs show                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| 22 Dec, 14:54:08    | The first failed agent request, plan `76e28492`: `http_error` after 0.9 s                               |
| 22 Dec, 14:57:14    | The third failed request in the hour, plan `4898be3a`, ends. The alert fires: 0 of 3 requests were good |
| 22 Dec, 15:04:36    | The last of 10 failed agent requests of that day                                                        |
| 23 Dec, about 13:44 | We open `/ops`, see the alert, and send one request. The answer names HTTP 404                          |
| 23 Dec, 13:58:29    | The first good request after the fix, plan `d5ef8c01`: 9.5 s for the places and 7.3 s for the schedule  |
| 23 Dec, 19:05:19    | The alert resolves: 90% or more of the requests of the last hour are good                               |

The deploy had one fixed provider, `relace/fp4`, and the client allowed no other one. OpenRouter no
longer listed that provider for our model. We removed `OPENROUTER_PROVIDER` on Render, so OpenRouter
now picks a provider that is up.

The alert worked, but nobody saw it for about 23 hours. The server sent no email, so `notified` is
false. The email address was not set on that day, and the Gmail path does not work on the deploy.

The runs of 23 Dec also hold one failed request with the model `deepseek/alert-drill`. We set that
wrong name for a planned test of the alert, before we knew that the alert had fired. We removed it.

## Manual mode and the agent

The comparison of the two modes on 10 requests is in
[`docs/manual-vs-agent.md`](docs/manual-vs-agent.md). The median of agent time ÷ manual time is
0.53, so the agent misses the target of at most half.

## Post-mortem

[`docs/postmortem/2026-12-15-eval-unanswered-tool-calls.md`](docs/postmortem/2026-12-15-eval-unanswered-tool-calls.md):
the eval gate went red on 15 Dec 2026, because the runner kept tool calls that it did not run.

## Walkthrough recording

<https://www.youtube.com/watch?v=Sv72y5sYNJU> (unlisted, 3 minutes 21 seconds)

We made the recording on 24 Dec 2026 at 15:20 (UTC+7), after the tag `pa5`. The page footer in it
shows `f066344`, the commit of the tag.
