# PA#3: prototype with the LLM feature running

Team: Ngo Tran Quang Dat (23127341), Ho Van Khai (23127059), Nguyen Gia Huy (23127378).

Repository: https://github.com/quangdat2511/ai-travel-planner, tag `pa3`.

## Deployment

URL: https://ai-travel-planner-l9kk.onrender.com

The deployment is a Docker web service on the free plan of Render, in Singapore. The data is in Neon
Postgres, in Singapore. It stays up until the PA#4 marks are out. The free plan sleeps after 15
minutes without a request, so the first request can take about 50 seconds.

The backend calls `deepseek/deepseek-v4.1-flash-1017` on OpenRouter (provider `relace/fp4`,
`reasoning.effort = low`, \$0.08/\$0.10 per 1M input/output tokens). The key is only in the
environment variables of the backend. README, "Model and spending cap", gives the variables and the
cost of one plan.

## Test accounts

The four accounts are members of the group "Cuối tuần ở Sài Gòn". They hold no real data. Anyone who
reads this repository can use them. So each account can start at most 20 new plans a day
(`PLAN_DAILY_LIMIT`), and the caps are small.

| Member | Email               | Password                             | Role   | Cap (VND) |
| ------ | ------------------- | ------------------------------------ | ------ | --------- |
| An     | `an@example.test`   | `copper island lotus mango 968`      | owner  | 3,000,000 |
| Bình   | `binh@example.test` | `orchid island harbor lantern 172`   | member | 2,000,000 |
| Chi    | `chi@example.test`  | `thunder coconut pagoda lantern 872` | member | 1,500,000 |
| Dũng   | `dung@example.test` | `noodle pepper thunder lantern 197`  | member | 1,000,000 |

The group total is 8,000,000 VND. An owns the group. The lowest cap in the group is 1,000,000 VND
(Dũng), so the validator applies 1,000,000 VND to every member (`docs/contract/plans.md`, V4).

## Place data

- The API serves `data/`: the export `atp-data-export` of the product owners, checked on 24 Nov
  2026, added byte for byte in commit `3a06e63`. It has 150 places, 602 menu items and the
  motorbike travel time matrix. README, "Data", gives the SHA-256 of each file.
- The agent command and `eval.mjs` read `travel-eval/data/`: the `data/` folder of the product
  owners' repository at commit `50d277c`, with the published `weather.json`, byte for byte. It has
  the same 150 places, opening hours, prices and menu items as `data/`. It adds image credits.

## Agent command and committed run

```sh
npm run eval:agent -- --data travel-eval/data \
  --requests travel-eval/dev-set/requests.jsonl \
  --out runs/dev
node travel-eval/eval.mjs --data travel-eval/data \
  --requests travel-eval/dev-set/requests.jsonl \
  --plans runs/dev/plans.jsonl --tools runs/dev/tool-log.jsonl
```

The command reads the weather from `<data>/weather.json`, never from the live forecast. It writes
`plans.jsonl` and `tool-log.jsonl`, with each tool call logged as the model made it.

| Run         | Requests                               | `eval.mjs` result                                                                                                                                                                          |
| ----------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runs/dev`  | the published dev set, 12 requests     | PASS: 12 of 12 plans valid, 0 violations, 0 plans over a cap or the group total. 100% (107 of 107) tool calls with the right structure. p90 12.3 s (slowest 16.7 s). At most 12 tool calls |
| `runs/team` | `eval/team-requests.jsonl`, 3 requests | PASS: 3 of 3 plans valid, 100% (31 of 31) tool calls with the right structure. p90 10.4 s                                                                                                  |

The team requests have a group with different caps, a museum on its closed weekday, and outdoor
places inside the forecast window. The reports are `runs/dev/report.txt` and
`runs/team/report.txt`. On 14 Dec 2026, a run with OpenRouter (`deepseek/deepseek-v4.1-flash-1017`,
provider `relace/fp4`, `reasoning.effort = low`) produced these reports (replacing the earlier
Gemini run of 11/12 valid at p90 49.8 s on `runs/dev` and 3/3 valid at p90 6 s on `runs/team`).

## Recording

Link: https://drive.google.com/file/d/1CySjM2RYJAznPhp3I-9biJY6GQC3sjTO/view?usp=sharing

The recording shows one group plan on the deployment, from the request to Save.

## What we checked on the deployment

On 12 Dec 2026, we sent direct requests with the accounts above. The results are in the comments on
issue #18.

- Criterion 1: search, the place detail with its menu, and the caps. Bình sets her own cap: 200. Bình
  or the owner sets another member's cap: 403. Another group: 404. No session: 401.
- Criterion 3: before Save, Bình gets 404 on An's proposed plan and draft, for `GET`, `PUT`,
  `confirm-places` and `save`. Her list of plans does not show them. A pinned place is in the
  schedule, and a removed place is not. Two Saves share one plan with the same `savedAt`.
- Criterion 4: Save refuses a place closed on that day (V2), a member over the lowest cap (V4), a gap
  shorter than the travel time (V3), an invented place (V1) and an invented item (V1). Each answer
  is `422 plan-invalid` and names the rule. A draft that the user changed is checked at Save too.
- The JavaScript that the deployment sends has no `sk-or-` (the start of an OpenRouter key), no
  `AIza` (Gemini), no `OPENROUTER`, no `OPENCODE`, no `CURSOR_SECRET`, no `DATABASE_URL` and no
  `postgres://`.
