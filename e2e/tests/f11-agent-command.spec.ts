import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '../support/test.js';

// F11. The agent command and the eval gate.

const root = fileURLToPath(new URL('../..', import.meta.url));
const REQUESTS = 'travel-eval/dev-set/requests.jsonl';

/** The two commands of the CI job `eval`, with the fake model in the place of the real one. */
function runEval(out: string, modelUrl: string) {
  const agent = spawnSync(
    `npm run eval:agent -- --data travel-eval/data --requests ${REQUESTS} --out ${out}`,
    {
      cwd: root,
      shell: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        OPENROUTER_API_KEY: 'xxxxxxxxxxxxxxxx',
        OPENROUTER_MODE: 'api',
        OPENROUTER_BASE_URL: modelUrl,
      },
    },
  );
  const score = spawnSync(
    process.execPath,
    [
      'travel-eval/eval.mjs',
      ...['--data', 'travel-eval/data', '--requests', REQUESTS],
      ...['--plans', `${out}/plans.jsonl`, '--tools', `${out}/tool-log.jsonl`],
    ],
    { cwd: root, encoding: 'utf8' },
  );
  return { agent, score };
}

const linesOf = (file: string) => readFileSync(`${root}/${file}`, 'utf8').trim().split('\n');

test('one command writes the plans and the tool log, and eval.mjs passes them', ({ server }) => {
  const out = `e2e/test-results/eval-good-${String(process.pid)}`;
  const { agent, score } = runEval(out, server.modelUrl);
  expect(agent.status, agent.stderr).toBe(0);
  expect(score.status, score.stdout).toBe(0);
  const ids = linesOf(REQUESTS).map((line) => (JSON.parse(line) as { id: string }).id);
  expect(
    linesOf(`${out}/plans.jsonl`).map((l) => (JSON.parse(l) as { requestId: string }).requestId),
  ).toEqual(ids);
  expect(linesOf(`${out}/tool-log.jsonl`).length).toBeGreaterThanOrEqual(ids.length);
});

test('the gate goes red when the agent invents a place', async ({ server }) => {
  await server.setModel('ignores-caps');
  const { agent, score } = runEval(
    `e2e/test-results/eval-bad-${String(process.pid)}`,
    server.modelUrl,
  );
  expect(agent.status, agent.stderr).toBe(0);
  expect(score.status).toBe(1);
  expect(score.stdout).toContain('FAIL');
});

test('CI runs both commands in the job eval, and the job can fail', () => {
  const workflow = readFileSync(`${root}/.github/workflows/ci.yml`, 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  // The job ends at the next line with an indent of two spaces.
  const job = /^ {2}eval:\n(?: {4}.*\n|\n)+/m.exec(`${workflow}\n`)?.[0] ?? '';
  const commands = job
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  for (const requests of [REQUESTS, 'eval/team-requests.jsonl']) {
    expect(commands.split(`--requests ${requests}`)).toHaveLength(3); // the agent, then eval.mjs
  }
  expect(commands).toContain('npm run eval:agent --');
  expect(commands).toContain('node travel-eval/eval.mjs');
  expect(commands).not.toMatch(/continue-on-error|\|\| true/);
});
