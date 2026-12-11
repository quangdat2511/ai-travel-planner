import { z } from 'zod';
import type { Weekday } from '../places/catalog.js';
import type { PlaceRecord } from '../places/place.js';
import type { PlaceRepository } from '../places/repository.js';
import type { PlanCatalog } from './catalog.js';
import { computeCost } from './cost.js';
import type { Forecast } from './forecast.js';
import {
  addTokenUsage,
  EMPTY_USAGE,
  ModelClientError,
  type ModelClient,
  type ModelMessage,
  type ModelToolDefinition,
  type TokenUsage,
} from './model-client.js';
import { parsePlan, type Plan, type PlanStop } from './schedule.js';
import type { SpendingLimits } from './spending.js';
import { dayNumberOf, weekdayOfDayNumber } from './time.js';
import {
  executePlanTool,
  PLAN_TOOL_DEFINITIONS,
  type ToolContext,
  type ToolDeps,
  type ToolLogEntry,
} from './tools.js';
import { validatePlan } from './validator.js';

export const MAX_REPAIR_ROUNDS = 2;
export const MAX_TOOL_CALLS = 12;
export const MAX_DURATION_MS = 90_000;

const STEP1_TOOL_NAMES = new Set(['get_profile', 'search_places', 'get_menu']);
const STEP1_TOOLS: readonly ModelToolDefinition[] = PLAN_TOOL_DEFINITIONS.filter((t) =>
  STEP1_TOOL_NAMES.has(t.name),
);

export type AgentLimitReason = 'repair_rounds' | 'tool_calls' | 'timeout';

export interface ProposedPlace {
  placeId: string;
  reason: string;
}

export interface TripWindow {
  id: string;
  groupId: string;
  title: string;
  startDate: string;
  endDate: string;
}

export interface ProposePlacesInput {
  trip: TripWindow;
  userId?: string;
  prompt: string | null;
  memberInterests: readonly string[];
  catalog: PlanCatalog;
}

export interface ProposePlacesOutput {
  places: readonly ProposedPlace[];
  dayFrame: string | null;
  warnings: readonly string[];
}

export interface BuildScheduleInput {
  trip: TripWindow;
  userId?: string;
  prompt: string | null;
  keptPlaceIds: readonly string[];
  pinnedPlaceIds: readonly string[];
  removedPlaceIds: readonly string[];
  spending: SpendingLimits;
  catalog: PlanCatalog;
  forecast: Forecast | null;
}

export interface BuildScheduleOutput {
  schedule: Plan;
  warnings: readonly string[];
}

export interface PlanAgent {
  proposePlaces(input: ProposePlacesInput): Promise<ProposePlacesOutput>;
  buildSchedule(input: BuildScheduleInput): Promise<BuildScheduleOutput>;
}

export interface PlanAgentRunLog {
  phase: 'propose_places' | 'build_schedule';
  startedAt: string;
  durationMs: number;
  model: string;
  prompts: readonly ModelMessage[];
  toolCalls: readonly ToolLogEntry[];
  repairRounds: number;
  blockedViolations: readonly string[];
  limitReached: AgentLimitReason | null;
  warnings: readonly string[];
  usage: TokenUsage;
}

export interface ModelPlanAgentOptions {
  modelClient: ModelClient;
  toolDeps: Omit<ToolDeps, 'catalog' | 'forecast' | 'now'>;
  now?: () => Date;
  onRunLog?: (log: PlanAgentRunLog) => void;
}

const proposeOutputSchema = z.object({
  places: z
    .array(
      z.object({
        placeId: z.string().min(1),
        reason: z.string().trim().min(1),
        score: z.number().min(0).max(10).optional(),
      }),
    )
    .min(1),
  dayFrame: z.string().trim().min(1).nullable().optional(),
});

interface LoopState {
  messages: ModelMessage[];
  toolLog: ToolLogEntry[];
  toolCallsUsed: number;
  usage: TokenUsage;
  deadlineMs: number;
  limitReached: AgentLimitReason | null;
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  const cleaned = stripJsonFence(raw);
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function limitWarning(reason: AgentLimitReason): string {
  switch (reason) {
    case 'repair_rounds':
      return `Reached maximum of ${MAX_REPAIR_ROUNDS} repair rounds; returning best draft with remaining issues.`;
    case 'tool_calls':
      return `Reached maximum of ${MAX_TOOL_CALLS} tool calls; returning best draft.`;
    case 'timeout':
      return `Exceeded ${MAX_DURATION_MS / 1000}-second time limit; returning best draft.`;
  }
}

function checkPinRemoveInvariants(
  plan: Plan,
  pinnedPlaceIds: readonly string[],
  removedPlaceIds: readonly string[],
): string[] {
  const present = new Set(plan.days.flatMap((d) => d.stops.map((s) => s.placeId)));
  const errors: string[] = [];
  for (const id of pinnedPlaceIds) {
    if (!present.has(id)) {
      errors.push(`Pinned place "${id}" is missing from the schedule.`);
    }
  }
  for (const id of removedPlaceIds) {
    if (present.has(id)) {
      errors.push(`Removed place "${id}" must not appear in the schedule.`);
    }
  }
  return errors;
}

/**
 * Real planning agent running the two-step workflow with hard limits enforced in code:
 * 2 repair rounds, 12 tool calls, and 90 seconds.
 */
export class ModelPlanAgent implements PlanAgent {
  private readonly modelClient: ModelClient;
  private readonly toolDeps: Omit<ToolDeps, 'catalog' | 'forecast' | 'now'>;
  private readonly now: () => Date;
  private readonly onRunLog: ((log: PlanAgentRunLog) => void) | undefined;
  private readonly fallback: FakePlanAgent;

  constructor(options: ModelPlanAgentOptions) {
    this.modelClient = options.modelClient;
    this.toolDeps = options.toolDeps;
    this.now = options.now ?? (() => new Date());
    this.onRunLog = options.onRunLog;
    this.fallback = new FakePlanAgent(options.toolDeps.places);
  }

  async proposePlaces(input: ProposePlacesInput): Promise<ProposePlacesOutput> {
    const startedAt = this.now();
    const state: LoopState = {
      messages: [
        {
          role: 'system',
          content: [
            'You are a travel planning assistant for Ho Chi Minh City.',
            'Use only the provided tools (get_profile, search_places, get_menu) to inspect candidate places.',
            'Score each candidate 0-10 against member interests and write a one-sentence reason grounded in tool data.',
            'Return JSON ONLY: {"places":[{"placeId":"...","score":8,"reason":"..."}],"dayFrame":"..."} with 8 to 12 places.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            tripTitle: input.trip.title,
            startDate: input.trip.startDate,
            endDate: input.trip.endDate,
            prompt: input.prompt,
            memberInterests: input.memberInterests,
          }),
        },
      ],
      toolLog: [],
      toolCallsUsed: 0,
      usage: { ...EMPTY_USAGE },
      deadlineMs: startedAt.getTime() + MAX_DURATION_MS,
      limitReached: null,
    };

    const initialPrompts = [...state.messages];
    const toolContext: ToolContext = {
      userId: input.userId ?? 'anonymous',
      groupId: input.trip.groupId,
      spending: { kind: 'group', totalVnd: null, capsVnd: {} },
      toolLog: state.toolLog,
    };
    const fullDeps: ToolDeps = {
      ...this.toolDeps,
      catalog: input.catalog,
      forecast: null,
      now: this.now,
    };

    const blockedViolations: string[] = [];
    const warnings: string[] = [];
    let bestProposal: ProposePlacesOutput | null = null;
    let repairRounds = 0;

    for (let attempt = 0; attempt <= MAX_REPAIR_ROUNDS; attempt += 1) {
      if (attempt > 0) repairRounds = attempt;

      const turn = await this.runTurnWithTools(state, STEP1_TOOLS, toolContext, fullDeps);
      if (turn.kind === 'limit') {
        state.limitReached = turn.reason;
        warnings.push(limitWarning(turn.reason));
        break;
      }

      const parsed = this.parseProposeResponse(turn.content, input.catalog);
      if (parsed.ok) {
        bestProposal = parsed.output;
        if (parsed.output.places.length >= 8) {
          break;
        }
        blockedViolations.push(
          `Expected 8 to 12 valid places, got ${parsed.output.places.length}.`,
        );
      } else {
        blockedViolations.push(parsed.error);
      }

      if (attempt >= MAX_REPAIR_ROUNDS) {
        state.limitReached = 'repair_rounds';
        warnings.push(limitWarning('repair_rounds'));
        break;
      }

      state.messages.push({
        role: 'user',
        content: `Invalid proposal (${blockedViolations.at(-1) ?? 'bad format'}). Return valid JSON with 8 to 12 existing placeIds.`,
      });
    }

    let finalOutput: ProposePlacesOutput;
    if (bestProposal !== null && bestProposal.places.length >= 8) {
      finalOutput = { ...bestProposal, warnings };
    } else {
      const fb = await this.fallback.proposePlaces(input);
      const merged = mergeProposedPlaces(bestProposal?.places ?? [], fb.places);
      if (warnings.length === 0) {
        warnings.push('Model output could not produce 8-12 valid places; supplemented draft.');
      }
      finalOutput = {
        places: merged,
        dayFrame: bestProposal?.dayFrame ?? fb.dayFrame,
        warnings,
      };
    }

    this.emitRunLog({
      phase: 'propose_places',
      startedAt: startedAt.toISOString(),
      durationMs: Math.max(0, this.now().getTime() - startedAt.getTime()),
      model: this.modelClient.model,
      prompts: initialPrompts,
      toolCalls: state.toolLog,
      repairRounds,
      blockedViolations,
      limitReached: state.limitReached,
      warnings: finalOutput.warnings,
      usage: state.usage,
    });

    return finalOutput;
  }

  async buildSchedule(input: BuildScheduleInput): Promise<BuildScheduleOutput> {
    const startedAt = this.now();
    const state: LoopState = {
      messages: [
        {
          role: 'system',
          content: [
            'You are a travel schedule builder for Ho Chi Minh City.',
            'Build a valid schedule JSON with days, stops (placeId, arrive HH:MM, leave HH:MM, items: [{memberId, itemId}]).',
            'Include ALL pinnedPlaceIds and NEVER include any removedPlaceIds.',
            'Use compute_cost and validate_plan tools to verify rules V1-V5 and spending limits.',
            'Return JSON ONLY: {"schedule":{"days":[...]}}.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            tripTitle: input.trip.title,
            startDate: input.trip.startDate,
            endDate: input.trip.endDate,
            prompt: input.prompt,
            keptPlaceIds: input.keptPlaceIds,
            pinnedPlaceIds: input.pinnedPlaceIds,
            removedPlaceIds: input.removedPlaceIds,
            spending: input.spending,
            hasForecast: input.forecast !== null,
          }),
        },
      ],
      toolLog: [],
      toolCallsUsed: 0,
      usage: { ...EMPTY_USAGE },
      deadlineMs: startedAt.getTime() + MAX_DURATION_MS,
      limitReached: null,
    };

    const initialPrompts = [...state.messages];
    const toolContext: ToolContext = {
      userId: input.userId ?? 'anonymous',
      groupId: input.trip.groupId,
      spending: input.spending,
      toolLog: state.toolLog,
    };
    const fullDeps: ToolDeps = {
      ...this.toolDeps,
      catalog: input.catalog,
      forecast: input.forecast,
      now: this.now,
    };

    const blockedViolations: string[] = [];
    const warnings: string[] = [];
    let bestSchedule: Plan | null = null;
    let bestViolationCount = Number.POSITIVE_INFINITY;
    let bestSatisfiesPinRemove = false;
    let repairRounds = 0;

    for (let attempt = 0; attempt <= MAX_REPAIR_ROUNDS; attempt += 1) {
      if (attempt > 0) repairRounds = attempt;

      const turn = await this.runTurnWithTools(state, PLAN_TOOL_DEFINITIONS, toolContext, fullDeps);
      if (turn.kind === 'limit') {
        state.limitReached = turn.reason;
        warnings.push(limitWarning(turn.reason));
        break;
      }

      const extracted = extractScheduleCandidate(turn.content);
      if (!extracted.ok) {
        blockedViolations.push(extracted.error);
        if (attempt >= MAX_REPAIR_ROUNDS) {
          state.limitReached = 'repair_rounds';
          warnings.push(limitWarning('repair_rounds'));
          break;
        }
        state.messages.push({
          role: 'user',
          content: `Schedule schema error: ${extracted.error}. Fix and return valid JSON.`,
        });
        continue;
      }

      const plan = extracted.plan;
      const pinRemoveErrors = checkPinRemoveInvariants(
        plan,
        input.pinnedPlaceIds,
        input.removedPlaceIds,
      );
      const validation = validatePlan(plan, {
        catalog: input.catalog,
        spending: input.spending,
        forecast: input.forecast,
      });
      // Compute cost in code to ensure it is always derived from dataset menu, never model output.
      computeCost(plan, input.catalog, input.spending);

      const allIssues = [
        ...pinRemoveErrors,
        ...validation.violations.map((v) => `${v.rule} (${v.path}): ${v.message}`),
      ];
      const satisfiesPinRemove = pinRemoveErrors.length === 0;
      const isBetter =
        bestSchedule === null ||
        (satisfiesPinRemove && !bestSatisfiesPinRemove) ||
        (satisfiesPinRemove === bestSatisfiesPinRemove &&
          validation.violations.length < bestViolationCount);

      if (isBetter) {
        bestSchedule = plan;
        bestViolationCount = validation.violations.length;
        bestSatisfiesPinRemove = satisfiesPinRemove;
      }

      if (allIssues.length === 0) {
        break;
      }

      blockedViolations.push(...allIssues);

      if (attempt >= MAX_REPAIR_ROUNDS) {
        state.limitReached = 'repair_rounds';
        warnings.push(limitWarning('repair_rounds'));
        break;
      }

      state.messages.push({
        role: 'user',
        content: `Schedule has issues that must be fixed:\n- ${allIssues.join('\n- ')}\nRepair and return valid JSON.`,
      });
    }

    let finalSchedule: Plan;
    if (bestSchedule !== null && bestSatisfiesPinRemove) {
      finalSchedule = bestSchedule;
    } else {
      const fb = await this.fallback.buildSchedule(input);
      finalSchedule = fb.schedule;
      if (warnings.length === 0) {
        warnings.push(
          'Model schedule violated pin/remove or schema rules; using safe fallback draft.',
        );
      }
    }

    this.emitRunLog({
      phase: 'build_schedule',
      startedAt: startedAt.toISOString(),
      durationMs: Math.max(0, this.now().getTime() - startedAt.getTime()),
      model: this.modelClient.model,
      prompts: initialPrompts,
      toolCalls: state.toolLog,
      repairRounds,
      blockedViolations,
      limitReached: state.limitReached,
      warnings,
      usage: state.usage,
    });

    return {
      schedule: finalSchedule,
      warnings,
    };
  }

  private async runTurnWithTools(
    state: LoopState,
    tools: readonly ModelToolDefinition[],
    toolContext: ToolContext,
    toolDeps: ToolDeps,
  ): Promise<
    { kind: 'message'; content: string | null } | { kind: 'limit'; reason: AgentLimitReason }
  > {
    for (;;) {
      const remainingMs = state.deadlineMs - this.now().getTime();
      if (remainingMs <= 0) {
        return { kind: 'limit', reason: 'timeout' };
      }

      let response;
      try {
        response = await this.modelClient.generate({
          messages: state.messages,
          tools,
          timeoutMs: remainingMs,
        });
      } catch (error) {
        if (error instanceof ModelClientError && error.code === 'timeout') {
          return { kind: 'limit', reason: 'timeout' };
        }
        throw error;
      }

      state.usage = addTokenUsage(state.usage, response.usage);

      if (this.now().getTime() >= state.deadlineMs) {
        return { kind: 'limit', reason: 'timeout' };
      }

      if (response.toolCalls.length === 0) {
        state.messages.push({
          role: 'assistant',
          content: response.content,
        });
        return { kind: 'message', content: response.content };
      }

      state.messages.push({
        role: 'assistant',
        content: response.content,
        toolCalls: response.toolCalls,
      });

      for (const call of response.toolCalls) {
        if (this.now().getTime() >= state.deadlineMs) {
          return { kind: 'limit', reason: 'timeout' };
        }
        if (state.toolCallsUsed >= MAX_TOOL_CALLS) {
          return { kind: 'limit', reason: 'tool_calls' };
        }

        const result = await executePlanTool(call.name, call.arguments, toolContext, toolDeps);
        state.toolCallsUsed += 1;
        state.messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(result),
        });
      }
    }
  }

  private parseProposeResponse(
    content: string | null,
    catalog: PlanCatalog,
  ): { ok: true; output: ProposePlacesOutput } | { ok: false; error: string } {
    const obj = parseJsonObject(content);
    if (obj === null) {
      return { ok: false, error: 'Model response is not a JSON object.' };
    }
    const parsed = proposeOutputSchema.safeParse(obj);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      };
    }

    const seen = new Set<string>();
    const validPlaces: ProposedPlace[] = [];
    for (const item of parsed.data.places) {
      if (seen.has(item.placeId)) continue;
      if (catalog.place(item.placeId) === undefined) continue;
      seen.add(item.placeId);
      validPlaces.push({ placeId: item.placeId, reason: item.reason });
      if (validPlaces.length >= 12) break;
    }

    return {
      ok: true,
      output: {
        places: validPlaces,
        dayFrame: parsed.data.dayFrame ?? null,
        warnings: [],
      },
    };
  }

  private emitRunLog(log: PlanAgentRunLog): void {
    this.onRunLog?.(log);
  }
}

function extractScheduleCandidate(
  content: string | null,
): { ok: true; plan: Plan } | { ok: false; error: string } {
  const obj = parseJsonObject(content);
  if (obj === null) {
    return { ok: false, error: 'Model response is not a JSON object.' };
  }
  const rawSchedule =
    typeof obj.schedule === 'object' && obj.schedule !== null && !Array.isArray(obj.schedule)
      ? (obj.schedule as Record<string, unknown>)
      : obj;

  // Strip any extra top-level money fields (e.g. totalVnd, cost) before strict zod validation.
  const sanitized = { days: rawSchedule.days };
  const parsed = parsePlan(sanitized);
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.issues.map((i) => `${i.path}: ${i.message}`).join('; '),
    };
  }
  return { ok: true, plan: parsed.plan };
}

function mergeProposedPlaces(
  primary: readonly ProposedPlace[],
  fallback: readonly ProposedPlace[],
): ProposedPlace[] {
  const seen = new Set(primary.map((p) => p.placeId));
  const result = [...primary];
  for (const item of fallback) {
    if (result.length >= 8) break;
    if (seen.has(item.placeId)) continue;
    seen.add(item.placeId);
    result.push(item);
  }
  return result.slice(0, 12);
}

export class FakePlanAgent implements PlanAgent {
  constructor(private readonly places: PlaceRepository) {}

  async proposePlaces(input: ProposePlacesInput): Promise<ProposePlacesOutput> {
    const all = await this.places.list();
    const candidates = all.filter((p) => p.openingHours !== null && p.menuItemCount > 0);
    const interestSet = new Set(input.memberInterests);
    const scored = [...candidates].sort((a, b) => {
      const aMatch = a.interests.some((i) => interestSet.has(i)) ? 1 : 0;
      const bMatch = b.interests.some((i) => interestSet.has(i)) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const chosen = scored.slice(0, 10);
    return {
      places: chosen.map((p) => ({
        placeId: p.id,
        reason: input.prompt
          ? `Fits "${input.prompt}" (${p.typeName})`
          : `Recommended ${p.typeName} in ${p.districtName}`,
      })),
      dayFrame: 'Morning sightseeing, afternoon cafe, evening local food',
      warnings: [],
    };
  }

  buildSchedule(input: BuildScheduleInput): Promise<BuildScheduleOutput> {
    const removed = new Set(input.removedPlaceIds);
    const pinned = input.pinnedPlaceIds.filter((id) => !removed.has(id));
    const pinnedSet = new Set(pinned);
    const others = input.keptPlaceIds.filter((id) => !removed.has(id) && !pinnedSet.has(id));
    const orderedIds = [...pinned, ...others].slice(0, SLOT_HOURS.length);

    const date = input.trip.startDate;
    const weekday = weekdayOfDayNumber(dayNumberOf(date));
    const stops: PlanStop[] = [];

    orderedIds.forEach((placeId, index) => {
      const place = input.catalog.place(placeId);
      const slot = pickSlotForPlace(place, weekday, index);
      stops.push({
        placeId,
        arrive: slot.arrive,
        leave: slot.leave,
        items: [],
      });
    });

    return Promise.resolve({
      schedule: {
        days: [{ date, stops }],
      },
      warnings: [],
    });
  }
}

const SLOT_HOURS: readonly { arrive: string; leave: string }[] = [
  { arrive: '09:00', leave: '10:00' },
  { arrive: '11:00', leave: '12:00' },
  { arrive: '14:30', leave: '15:30' },
  { arrive: '18:00', leave: '19:00' },
];

function pickSlotForPlace(
  place: PlaceRecord | undefined,
  weekday: Weekday,
  index: number,
): { arrive: string; leave: string } {
  const defaultSlot = SLOT_HOURS[index % SLOT_HOURS.length] ?? { arrive: '09:00', leave: '10:00' };
  if (place?.openingHours == null) return defaultSlot;
  const intervals = place.openingHours[weekday];
  if (intervals.length === 0) return defaultSlot;
  for (const slot of SLOT_HOURS.slice(index)) {
    if (intervals.some((iv) => slot.arrive >= iv.open && slot.leave <= iv.close)) {
      return slot;
    }
  }
  return defaultSlot;
}
