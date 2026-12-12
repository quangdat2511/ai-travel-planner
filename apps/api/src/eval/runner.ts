import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { loadDataset, type Dataset } from '../data/dataset.js';
import { MAX_DURATION_MS, MAX_REPAIR_ROUNDS, MAX_TOOL_CALLS, type AgentLimitReason } from '../plans/agent.js';
import { catalogOf, type PlanCatalog } from '../plans/catalog.js';
import {
  addTokenUsage,
  EMPTY_USAGE,
  ModelClientError,
  type ModelClient,
  type ModelMessage,
  type TokenUsage,
} from '../plans/model-client.js';
import { dayNumberOf, weekdayOfDayNumber } from '../plans/time.js';
import { EVAL_TOOL_DEFINITIONS, executeEvalTool, type EvalToolContext } from './tools.js';
import {
  evalStopSchema,
  membersOfRequest,
  parseEvalRequestsJsonl,
  type EvalPlanOutput,
  type EvalRequest,
  type EvalStop,
  type EvalToolLogLine,
} from './types.js';
import { computeEvalCost, validateEvalStops, type EvalViolation } from './validator.js';
import { inForecastWindow, loadEvalWeather, type EvalWeatherData } from './weather.js';

export interface RunEvalRequestDeps {
  modelClient: ModelClient;
  dataset: Dataset;
  catalog: PlanCatalog;
  weather: EvalWeatherData;
  now?: () => Date;
}

export interface RunEvalRequestResult {
  plan: EvalPlanOutput;
  toolLog: EvalToolLogLine[];
  valid: boolean;
  violations: EvalViolation[];
  limitReached: AgentLimitReason | null;
  repairRounds: number;
  usage: TokenUsage;
}

const stopsOutputSchema = z.object({
  stops: z.array(evalStopSchema),
});

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

function extractStops(
  content: string | null,
): { ok: true; stops: EvalStop[] } | { ok: false; error: string } {
  if (content === null) {
    return { ok: false, error: 'Model returned empty content.' };
  }
  const cleaned = stripJsonFence(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Try extracting the first JSON object from surrounding prose.
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return { ok: false, error: 'Model response is not valid JSON.' };
      }
    } else {
      return { ok: false, error: 'Model response is not valid JSON.' };
    }
  }

  const candidate = Array.isArray(parsed) ? { stops: parsed } : parsed;
  const checked = stopsOutputSchema.safeParse(candidate);
  if (!checked.success) {
    const detail = checked.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'stops'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: detail };
  }
  return { ok: true, stops: checked.data.stops };
}

function buildSystemPrompt(): string {
  return [
    'You are an AI Travel Planner for Ho Chi Minh City running in CLI eval mode.',
    'Use ONLY the 7 provided tools with their exact argument names. You have AT MOST 12 tool calls total — stay economical (aim for 5 to 9 calls).',
    'Recommended workflow:',
    '1. Call search_places (1-2 calls, filtering by date and/or priceLevel/type) to find verified candidate places open on the requested weekday(s).',
    '2. Call get_menu for your 1-3 chosen places (pick 1-2 stops per day on tight budgets/short windows, or 2 stops per day on full days).',
    '3. Call get_travel_time from startingPoint to your first stop of each day, and between consecutive stops.',
    '4. Call validate_plan with your draft stops BEFORE your final answer. Fix any violation reported.',
    'Strict rules:',
    '- Every requested date must have at least 1 stop.',
    '- Every stop must be within requested hours (from..to) AND inside one opening interval for that weekday.',
    '- Leave gap >= motorbike travel time from startingPoint starting at hours.from to the first stop of each day, and between consecutive stops.',
    '- Every member must choose at least one menu item at every stop (even a 0 VND entry ticket). Omit "for" to assign an item to all members, e.g. {"item":"p001-1"}.',
    '- Individual budget: member "me" total <= budget.amount.',
    '- Group budget: EVERY member total <= the LOWEST cap set by any member in the group, AND sum of all members <= budget.total.',
    '- Outdoor stops on dates inside the 7-day forecast window (asOf to asOf+6) must not touch an hour with rain > 60%.',
    'Return JSON ONLY with no extra text: {"stops":[{"date":"YYYY-MM-DD","place":"p001","start":"09:00","end":"10:30","items":[{"item":"p001-1"}]}]}',
  ].join('\n');
}

function buildUserPrompt(req: EvalRequest): string {
  const members = membersOfRequest(req);
  const lowestCap =
    req.budget.kind === 'group'
      ? req.budget.members
          .map((m) => m.cap ?? null)
          .filter((c): c is number => c !== null)
          .reduce<number | null>((min, c) => (min === null ? c : Math.min(min, c)), null)
      : null;

  const dateInfo = req.dates.map((date) => ({
    date,
    weekday: weekdayOfDayNumber(dayNumberOf(date)),
    inForecastWindow: inForecastWindow(req.asOf, date),
  }));

  return JSON.stringify({
    requestId: req.id,
    asOf: req.asOf,
    dates: dateInfo,
    hours: req.hours,
    startingPoint: req.startingPoint,
    budget: req.budget,
    effectivePerPersonCapVnd: req.budget.kind === 'individual' ? req.budget.amount : lowestCap,
    memberIds: members.map((m) => m.id),
    interests: req.interests,
  });
}

/**
 * Runs the planning agent on one eval request under the 3 hard limits:
 * 2 repair rounds, 12 tool calls, and 90 seconds.
 */
export async function runEvalRequest(
  req: EvalRequest,
  deps: RunEvalRequestDeps,
): Promise<RunEvalRequestResult> {
  const now = deps.now ?? (() => new Date());
  const startedMs = now().getTime();
  const deadlineMs = startedMs + MAX_DURATION_MS;

  const toolLog: EvalToolLogLine[] = [];
  const toolContext: EvalToolContext = {
    request: req,
    dataset: deps.dataset,
    catalog: deps.catalog,
    weather: deps.weather,
    toolLog,
  };

  const messages: ModelMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildUserPrompt(req) },
  ];

  let usage: TokenUsage = { ...EMPTY_USAGE };
  let limitReached: AgentLimitReason | null = null;
  let repairRounds = 0;
  let bestStops: EvalStop[] = [];
  let bestViolations: EvalViolation[] = [];
  let hasBest = false;

  for (let attempt = 0; attempt <= MAX_REPAIR_ROUNDS; attempt += 1) {
    if (attempt > 0) repairRounds = attempt;

    let turnContent: string | null = null;
    for (;;) {
      const remainingMs = deadlineMs - now().getTime();
      if (remainingMs <= 0) {
        limitReached = 'timeout';
        break;
      }

      let response;
      try {
        response = await deps.modelClient.generate({
          messages,
          tools: EVAL_TOOL_DEFINITIONS,
          timeoutMs: remainingMs,
        });
      } catch (error) {
        if (error instanceof ModelClientError && error.code === 'timeout') {
          limitReached = 'timeout';
          break;
        }
        throw error;
      }

      usage = addTokenUsage(usage, response.usage);

      if (now().getTime() >= deadlineMs) {
        limitReached = 'timeout';
        break;
      }

      if (response.toolCalls.length === 0) {
        messages.push({ role: 'assistant', content: response.content });
        turnContent = response.content;
        break;
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        toolCalls: response.toolCalls,
      });

      let hitLimitInTools = false;
      for (const call of response.toolCalls) {
        if (now().getTime() >= deadlineMs) {
          limitReached = 'timeout';
          hitLimitInTools = true;
          break;
        }
        if (toolLog.length >= MAX_TOOL_CALLS) {
          limitReached = 'tool_calls';
          hitLimitInTools = true;
          break;
        }

        const result = executeEvalTool(call.name, call.arguments, toolContext);
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(result),
        });
      }
      if (hitLimitInTools) break;
    }

    if (limitReached !== null) {
      break;
    }

    const extracted = extractStops(turnContent);
    if (!extracted.ok) {
      if (attempt >= MAX_REPAIR_ROUNDS) {
        limitReached = 'repair_rounds';
        break;
      }
      messages.push({
        role: 'user',
        content: `Invalid JSON output (${extracted.error}). Return JSON ONLY: {"stops":[...]}.`,
      });
      continue;
    }

    const validation = validateEvalStops(extracted.stops, req, deps.catalog, deps.weather);
    if (!hasBest || validation.violations.length < bestViolations.length) {
      bestStops = extracted.stops;
      bestViolations = validation.violations;
      hasBest = true;
    }

    if (validation.valid) {
      break;
    }

    if (attempt >= MAX_REPAIR_ROUNDS) {
      limitReached = 'repair_rounds';
      break;
    }

    const violationLines = validation.violations
      .map((v) => `- [${v.rule}]${v.stop !== null ? ` stop ${v.stop}` : ''}: ${v.message}`)
      .join('\n');
    messages.push({
      role: 'user',
      content: `Your plan failed validation:\n${violationLines}\nFix all violations and return JSON ONLY: {"stops":[...]}.`,
    });
  }

  // Always compute perPersonCost in code from the dataset menu, never from model output.
  const finalValidation = validateEvalStops(bestStops, req, deps.catalog, deps.weather);
  const finalCost = computeEvalCost(bestStops, req, deps.catalog);
  const durationMs = Math.max(0, now().getTime() - startedMs);
  const seconds = Math.round((durationMs / 1000) * 10) / 10;

  const plan: EvalPlanOutput = {
    requestId: req.id,
    stops: bestStops,
    perPersonCost: finalCost.perPersonCost,
    toolCalls: toolLog.length,
    seconds,
  };

  return {
    plan,
    toolLog,
    valid: finalValidation.valid,
    violations: finalValidation.violations,
    limitReached,
    repairRounds,
    usage,
  };
}

export interface RunEvalBatchOptions {
  dataDir: string;
  requestsPath: string;
  plansPath: string;
  toolsPath: string;
  modelClient: ModelClient;
  now?: () => Date;
  onProgress?: (
    index: number,
    total: number,
    req: EvalRequest,
    result: RunEvalRequestResult,
  ) => void;
}

export interface RunEvalBatchSummary {
  totalRequests: number;
  validPlans: number;
  totalToolCalls: number;
  totalUsage: TokenUsage;
}

export async function runEvalBatch(options: RunEvalBatchOptions): Promise<RunEvalBatchSummary> {
  const dataset = await loadDataset(options.dataDir);
  const catalog = catalogOf(dataset);
  const weather = await loadEvalWeather(options.dataDir);
  const requestsText = await readFile(options.requestsPath, 'utf8');
  const requests = parseEvalRequestsJsonl(requestsText);

  const planLines: string[] = [];
  const toolLines: string[] = [];
  let validPlans = 0;
  let totalToolCalls = 0;
  let totalUsage: TokenUsage = { ...EMPTY_USAGE };

  for (let i = 0; i < requests.length; i += 1) {
    const req = requests[i];
    if (req === undefined) continue;
    const result = await runEvalRequest(req, {
      modelClient: options.modelClient,
      dataset,
      catalog,
      weather,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });

    planLines.push(JSON.stringify(result.plan));
    for (const entry of result.toolLog) {
      toolLines.push(JSON.stringify(entry));
    }

    if (result.valid) validPlans += 1;
    totalToolCalls += result.toolLog.length;
    totalUsage = addTokenUsage(totalUsage, result.usage);
    options.onProgress?.(i + 1, requests.length, req, result);
  }

  await mkdir(dirname(options.plansPath), { recursive: true });
  await mkdir(dirname(options.toolsPath), { recursive: true });
  await writeFile(options.plansPath, `${planLines.join('\n')}\n`, 'utf8');
  await writeFile(options.toolsPath, `${toolLines.join('\n')}${toolLines.length > 0 ? '\n' : ''}`, 'utf8');

  return {
    totalRequests: requests.length,
    validPlans,
    totalToolCalls,
    totalUsage,
  };
}
