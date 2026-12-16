import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEvalConfig } from '../config.js';
import { createModelClient } from '../plans/model-client.js';
import { runEvalBatch } from './runner.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

interface CliArgs {
  dataDir: string;
  requestsPath: string;
  plansPath: string;
  toolsPath: string;
  model?: string;
  delayMs?: number;
}

function resolveInputPath(rawPath: string): string {
  const fromCwd = resolve(rawPath);
  if (existsSync(fromCwd)) return fromCwd;
  const fromRoot = resolve(REPO_ROOT, rawPath);
  if (existsSync(fromRoot)) return fromRoot;
  return fromCwd;
}

function resolveOutputPath(rawPath: string): string {
  // When invoked via `npm run eval:agent -w @atp/api`, cwd is apps/api; anchor relative output
  // paths to the repository root so `--out runs/dev` writes `<repo>/runs/dev`.
  if (rawPath.startsWith('/')) return rawPath;
  return resolve(REPO_ROOT, rawPath);
}

function usage(message?: string): never {
  if (message !== undefined) {
    console.error(`error: ${message}`);
  }
  console.error(
    'usage: npm run eval:agent -- --data <dir> --requests <file.jsonl> (--out <dir> | --plans <file.jsonl> --tools <file.jsonl>) [--model <name>]',
  );
  process.exit(2);
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === '--help' || token === '-h') usage();
    if (!['--data', '--requests', '--out', '--plans', '--tools', '--model', '--delay-ms'].includes(token)) {
      usage(`unknown argument ${token}`);
    }
    const next = argv[i + 1];
    if (next === undefined) usage(`${token} needs a value`);
    map.set(token.slice(2), next);
    i += 1;
  }

  const data = map.get('data');
  const requests = map.get('requests');
  if (data === undefined || requests === undefined) {
    usage('--data and --requests are required');
  }

  const outDir = map.get('out');
  const plans = map.get('plans') ?? (outDir !== undefined ? join(outDir, 'plans.jsonl') : undefined);
  const tools =
    map.get('tools') ?? (outDir !== undefined ? join(outDir, 'tool-log.jsonl') : undefined);
  if (plans === undefined || tools === undefined) {
    usage('provide --out <dir> or both --plans <file> and --tools <file>');
  }

  const model = map.get('model');
  const rawDelay = map.get('delay-ms');
  const delayMs = rawDelay !== undefined ? Number(rawDelay) : undefined;
  if (delayMs !== undefined && (!Number.isFinite(delayMs) || delayMs < 0)) {
    usage('--delay-ms must be a non-negative number');
  }
  return {
    dataDir: resolveInputPath(data),
    requestsPath: resolveInputPath(requests),
    plansPath: resolveOutputPath(plans),
    toolsPath: resolveOutputPath(tools),
    ...(model !== undefined ? { model } : {}),
    ...(delayMs !== undefined ? { delayMs } : {}),
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const config = loadEvalConfig();
  const effectiveConfig =
    args.model !== undefined ? { ...config, OPENROUTER_MODEL: args.model } : config;

  const modelClient = createModelClient(effectiveConfig);
  if (modelClient === null) {
    console.error(
      'error: OPENROUTER_API_KEY is not set (or set OPENROUTER_MODE=headless with the opencode CLI).',
    );
    process.exit(2);
  }

  console.error(
    `Running eval agent (model=${modelClient.model}) on ${args.requestsPath} with data=${args.dataDir}`,
  );
  const summary = await runEvalBatch({
    dataDir: args.dataDir,
    requestsPath: args.requestsPath,
    plansPath: args.plansPath,
    toolsPath: args.toolsPath,
    modelClient,
    ...(args.delayMs !== undefined ? { delayBetweenRequestsMs: args.delayMs } : {}),
    onProgress: (index, total, req, result) => {
      const status = result.valid
        ? 'VALID'
        : result.modelError !== undefined
          ? `MODEL_ERROR(${result.violations.length})`
          : `INVALID(${result.violations.length})`;
      console.error(
        `  [${index}/${total}] ${req.id}: ${status} · ${result.plan.stops.length} stop(s) · ${result.plan.toolCalls} tool call(s) · ${result.plan.seconds}s`,
      );
    },
  });

  console.error(
    `Done: ${summary.validPlans}/${summary.totalRequests} valid, ${summary.totalToolCalls} tool calls, ${summary.totalUsage.totalTokens} tokens (${summary.totalUsage.inputTokens} in, ${summary.totalUsage.outputTokens} out)`,
  );
  console.error(`Wrote plans: ${args.plansPath}`);
  console.error(`Wrote tools: ${args.toolsPath}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`eval:agent failed: ${message}`);
  process.exit(1);
});
