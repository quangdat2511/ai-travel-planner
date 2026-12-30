import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('test-edits.mjs', import.meta.url));
const OLD = 'apps/api/test/unit/price.test.ts';
let repo;

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

function commit(message, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    if (text === null) rmSync(join(repo, file));
    else writeFileSync(join(repo, file), text);
  }
  git('add', '-A');
  git('commit', '-q', '-m', message);
}

const check = () =>
  spawnSync(process.execPath, [SCRIPT, 'main', 'work'], { cwd: repo, encoding: 'utf8' });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'test-edits-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  commit('first', { [OLD]: "it('costs 100', () => {});\n", 'apps/api/src/price.ts': 'old\n' });
  git('switch', '-q', '-c', 'work');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

test('a changed line of a test on main needs a reason', () => {
  commit('fix: price', { [OLD]: "it('costs 90', () => {});\n", 'apps/api/src/price.ts': 'new\n' });
  const { status, stderr } = check();
  assert.equal(status, 1);
  assert.match(stderr, /price\.test\.ts: changes or removes 1 line/);
});

test('a deleted test file needs a reason', () => {
  commit('chore: clean', { [OLD]: null });
  assert.equal(check().status, 1);
});

test('a test that is switched off needs a reason, although no line goes away', () => {
  commit('test: more', { [OLD]: "it('costs 100', () => {});\nit.skip('is free', () => {});\n" });
  const { status, stderr } = check();
  assert.equal(status, 1);
  assert.match(stderr, /switches a test off/);
});

test('a change of the eval requests needs a reason', () => {
  git('switch', '-q', 'main');
  commit('eval', { 'eval/team-requests.jsonl': '{"id":"t01"}\n' });
  git('switch', '-q', '-c', 'work2');
  git('branch', '-q', '-f', 'work', 'work2');
  git('switch', '-q', 'work');
  commit('fix: eval', { 'eval/team-requests.jsonl': '{"id":"t02"}\n' });
  assert.equal(check().status, 1);
});

test('the reason in the commit of the change is enough, and the output shows it', () => {
  commit('fix: price\n\nTest-change: the contract says 90 since version 2', {
    [OLD]: "it('costs 90', () => {});\n",
  });
  const { status, stdout } = check();
  assert.equal(status, 0);
  assert.match(stdout, /the contract says 90 since version 2/);
});

test('a reason in a commit that does not touch the test does not count', () => {
  commit('fix: price', { [OLD]: "it('costs 90', () => {});\n" });
  commit('docs\n\nTest-change: the contract says 90 since version 2', { 'README.md': 'x\n' });
  assert.equal(check().status, 1);
});

test('an empty reason does not count', () => {
  commit('fix: price\n\nTest-change: ok', { [OLD]: "it('costs 90', () => {});\n" });
  assert.equal(check().status, 1);
});

test('a new test, a new line and a change of the code need no reason', () => {
  commit('feat: tax', {
    [OLD]: "it('costs 100', () => {});\nit('has tax', () => {});\n",
    'apps/web/test/tax.test.ts': "it('is new', () => {});\n",
    'apps/api/src/price.ts': 'new\n',
  });
  commit('feat: tax again', { 'apps/web/test/tax.test.ts': "it('is better', () => {});\n" });
  assert.equal(check().status, 0);
});
