// Stops a quiet change of a test. If a branch changes or removes a line of a test that is on main, or
// switches a test off, one of its commits must give the reason in its message:
//
//   Test-change: <why the old expectation was wrong>
//
// New tests and new lines need no reason. The check cannot judge the reason. It puts the change and
// the reason in front of the person who reviews the pull request.
//
// Usage: node scripts/test-edits.mjs [<base>] [<head>]   (default: origin/main and HEAD)

import { execFileSync } from 'node:child_process';

/** Tests, their helpers and configuration, and the requests and the data of the eval. */
const TEST_FILES =
  /^(apps\/[^/]+\/test\/|apps\/[^/]+\/vitest\.config\.ts$|e2e\/|eval\/|travel-eval\/|scripts\/[^/]+\.test\.mjs$)/;
const SWITCHED_OFF = /^\+.*\b(?:it|test|describe)\.(?:skip|only|fixme|fail|fails|todo)\b/m;
const REASON = /^Test-change: (\S.{9,})$/m;

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const [base = 'origin/main', head = 'HEAD'] = process.argv.slice(2);
const from = git('merge-base', base, head).trim();

const changes = git('diff', '--numstat', '--no-renames', '-z', from, head)
  .split('\0')
  .filter((line) => line !== '')
  .map((line) => {
    const [, removed, file] = line.split('\t');
    return { file, removed };
  })
  .filter(({ file }) => TEST_FILES.test(file));

const problems = [];
for (const { file, removed } of changes) {
  const isNew = git('ls-tree', from, '--', file) === '';
  const isOff = SWITCHED_OFF.test(git('diff', '-U0', from, head, '--', file));
  // Git reports `-` for a binary file.
  if ((isNew || removed === '0') && !isOff) continue;

  const reasons = git('log', '--no-merges', '--format=%h%x00%B%x01', `${from}..${head}`, '--', file)
    .split('\x01')
    .map((entry) => entry.trim().split('\0'))
    .flatMap(([commit, message = '']) => {
      const reason = REASON.exec(message)?.[1];
      return reason === undefined ? [] : [`${commit}: ${reason}`];
    });
  const what = isOff ? 'switches a test off' : `changes or removes ${removed} line(s)`;
  if (reasons.length === 0) problems.push(`${file}: ${what}`);
  else console.log(`ok   ${file}: ${what}\n     ${reasons.join('\n     ')}`);
}

if (problems.length > 0) {
  console.error(`\nThese test files change with no reason:\n  ${problems.join('\n  ')}`);
  console.error(
    '\nIf the code is wrong, fix the code. If the test is wrong, say why in the commit:',
  );
  console.error('  Test-change: <why the old expectation was wrong>');
  process.exit(1);
}
console.log(`${String(changes.length)} test file(s) changed. No test changed without a reason.`);
