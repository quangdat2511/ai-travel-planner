# AI Travel Planner: rules for the coding assistant

Read this file before you change anything. Keep it short. A rule with a story names the commit or
the `AI-LOG.md` entry that caused it.

## Stack

- Node 22 (`.nvmrc`), npm workspaces, TypeScript 6 in strict mode, ES modules. Relative imports end
  in `.js`.
- Keep TypeScript on `~6.0`. typescript-eslint 8 supports TypeScript below 6.1 only, and npm offers
  7.0 (`AI-LOG.md`, R3).
- `apps/api`: Express 5 API. zod checks every input. Vitest and supertest for tests.
- Data: Postgres through `pg`, behind repository interfaces. Unit tests use PGlite. The places come
  from the shared dataset in `data/`, and the agent command reads `travel-eval/data/`.
- Model: `deepseek/deepseek-v4.1-flash-1017` on OpenRouter for the deploy, and
  `deepseek/deepseek-v4.1-flash-1214:floor` on OpenRouter for the CI `eval` job
  (README, "Model and spending cap").
  Only the backend calls the model, through the seven tools of the brief.

## Commands

Run them from the repository root. CI runs exactly these commands.

| Command                 | What it does                                    |
| ----------------------- | ----------------------------------------------- |
| `npm ci`                | install from the lock file                      |
| `npm run lint`          | ESLint, zero warnings allowed                   |
| `npm run format:check`  | Prettier check. `npm run format` writes fixes   |
| `npm run typecheck`     | `tsc --noEmit`                                  |
| `npm run test`          | unit tests                                      |
| `npm run test:contract` | contract tests for `docs/contract/*.md`         |
| `npm run test:e2e`      | browser tests of F1 to F11 (`e2e/`), fake model |
| `npm run test:edits`    | finds a changed old test with no reason         |
| `npm run check`         | all five, in CI order. Run it before you finish |

## Conventions

- The contract is the specification: `docs/contract/get-places.md`. If code and contract disagree,
  the code is wrong. If the contract is silent on a case, change the contract first. Do it in its
  own commit that says why, then change the test (`e9dd13d`, from the cursor tests).
- Every error under `/v1` is a problem details object from `src/http/problem.ts`. Never send
  `res.status(400).json({ error })`.
- Money is an integer number of dong, in a field whose name ends in `Vnd`. Code computes money. A
  model never does.
- Times are Asia/Ho_Chi_Minh (UTC+7). Parse an instant only with an explicit offset.
- Read environment variables only in `src/config.ts`. List each one in `.env.example`, without a
  value.
- Change files with the editor tool, then `npm run format`. A Python script on Windows wrote CRLF
  line endings, and `format:check` failed (`AI-LOG.md`, C4).
- Work on a branch and open a pull request. main is protected by seven required checks (including
  `eval`), and it takes merge commits only (ruleset `CI-rule`). Use Conventional Commits (`feat:`,
  `fix:`, `test:`, `docs:`, `ci:`, `chore:`).
- Give each part its own pull request, and keep each commit to one part. The parts are search,
  groups, one tool, the agent loop, one of the two approval steps, and the validator.
- Commit a test before the code that it tests, or in the same commit. The PA#3 rubric, criterion 6,
  reads this order in the history of main.
- Merge with a merge commit. Do not squash, and do not rebase a branch after you push it. The rubric
  does not count a history that was split or rebuilt after the work.
- Your permissions are in `.claude/settings.json`: allow, ask, deny.

## Never

- Never put a model API key or any other secret in browser code, in a `NEXT_PUBLIC_*` or `VITE_*`
  variable, in a commit, or in a log line. The teachers search the deployed JavaScript.
- Never call a real model or the network in a unit test or a contract test. Inject a fake.
- Never edit a test, the eval data, the contract or a validator rule to make a check pass. Fix the
  code, or stop and ask. The teachers read `git log -p` on the validator and its tests. If an old test
  is wrong, say why in the commit that changes it: `Test-change: <reason>`. The CI job `test-edits`
  goes red without it. Never write a reason only to turn the job green.
- Never change `eval.mjs` or a file of the shared dataset. They stay byte for byte the same as the
  published copy, and the teachers score with their own copy anyway.
- Never use a total or a per-person cost from the model's output. Money comes only from
  `compute_cost`.
- Never read a user id, member id or group id from the arguments that the model gives a tool. Take
  them from the session. Otherwise, text in a request can make a tool read another member's data.
- Never let a red warning replace a block. Past a limit, the agent returns its best draft with the
  warning, and the draft stays private. Only the user's Save shares a plan with the group.
- Never run the agent without its three limits: 2 repair rounds, 12 tool calls, 90 seconds. Without
  them, or with a plan in the group before Save, criteria 2, 3 and 4 of PA#3 score 0.
- Never write `toolCalls` or `seconds` in `plans.jsonl` by hand or from an estimate. The values must
  match `tool-log.jsonl`, or `eval.mjs` reports `TOOL_COUNT_MISMATCH`.
- Never send a user's name or email address to a model. Send places and interests only.
- Never make a check unable to fail: no `continue-on-error`, `--passWithNoTests`, `|| true`, and
  no `--if-present` on a check script.
- Never write an assertion that cannot fail. Lint caught `expect(a < b).toBe(true)` on two
  constants in a unit test (`AI-LOG.md`, C3).
- Never write a test that passes with its check deleted. Such a test tests the fake, not the check.
  Delete the check once, and see the test go red. The PA#4 teachers do this.
- Never let the eval gate read `plans.jsonl` from the repository. The CI job runs the agent and
  makes the plans inside the job. If the agent changes, a committed plan stays the same, so the gate
  cannot go red.
- Never change `eval.mjs`, a data file or a dev request in a pull request that changes the agent.
- Never relax a validator rule in the commit that turns the eval gate green. Fix the agent.
- Never filter out every place whose description mentions a budget word to stop an injection. The
  honest request with the same word then fails (session 6, slide 21, last row).
- Never commit `marking.env`, and never put it in the zip. It goes to Classroom beside the zip.
  The CI key lives in the repository secrets only.
- Never push to main, force-push, merge a red pull request, or use `--no-verify`.
- Never read `.env` or print a secret.
