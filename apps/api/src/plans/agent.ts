import { z } from 'zod';
import type { TraceStep } from '../ops/trace.js';
import { placeStatus, type PlaceRecord } from '../places/place.js';
import type { PlaceRepository } from '../places/repository.js';
import { foldText } from '../places/text.js';
import type { PlanCatalog } from './catalog.js';
import type { Forecast } from './forecast.js';
import {
  addTokenUsage,
  calculateCostUsd,
  EMPTY_USAGE,
  ModelClientError,
  pricingForModel,
  type ModelClient,
  type ModelMessage,
  type ModelToolCall,
  type ModelToolDefinition,
  type TokenUsage,
} from './model-client.js';
import { parsePlan, type Plan, type PlanStop } from './schedule.js';
import type { SpendingLimits } from './spending.js';
import {
  clockToMinute,
  dateOfDayNumber,
  dayNumberOf,
  MINUTES_PER_DAY,
  stopEndMinute,
  stopStartMinute,
  weekdayOfDayNumber,
} from './time.js';
import {
  executePlanTool,
  PLAN_TOOL_DEFINITIONS,
  type ToolContext,
  type ToolDeps,
  type ToolLogEntry,
} from './tools.js';
import { isInsideOpeningHours, validatePlan } from './validator.js';

export const MAX_REPAIR_ROUNDS = 2;
export const MAX_TOOL_CALLS = 12;
export const MAX_DURATION_MS = 90_000;

const STEP1_TOOL_NAMES = new Set(['get_profile', 'search_places', 'get_menu']);
const STEP1_TOOLS: readonly ModelToolDefinition[] = PLAN_TOOL_DEFINITIONS.filter((t) =>
  STEP1_TOOL_NAMES.has(t.name),
);

export type AgentLimitReason = 'repair_rounds' | 'tool_calls' | 'timeout';

export interface AgentUsage {
  toolCalls: number;
  repairRounds: number;
  elapsedMs: number;
}

export function newAgentUsage(): AgentUsage {
  return { toolCalls: 0, repairRounds: 0, elapsedMs: 0 };
}

export interface ProposedPlace {
  placeId: string;
  reason: string;
  score?: number;
}

export interface TripWindow {
  id: string;
  groupId: string;
  title: string;
  startDate: string;
  endDate: string;
}

export interface ProposePlacesInput {
  agentUsage?: AgentUsage;
  /** The plan that the run belongs to, for the log and the trace. Never sent to the model. */
  planId?: string;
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
  agentUsage?: AgentUsage;
  /** The plan that the run belongs to, for the log and the trace. Never sent to the model. */
  planId?: string;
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
  planId: string | null;
  /** Each model call, tool call, repair round and validator run, in order. */
  steps: readonly TraceStep[];
  /** `error` when a model call failed and the run gave no result. */
  outcome: 'ok' | 'error';
  errorCode: string | null;
}

export interface ModelPlanAgentOptions {
  modelClient: ModelClient;
  toolDeps: Omit<ToolDeps, 'catalog' | 'forecast' | 'now'>;
  now?: () => Date;
  onRunLog?: (log: PlanAgentRunLog) => void;
  /** A run that a model error ended. `onRunLog` gets only the runs that gave a result. */
  onRunFailed?: (log: PlanAgentRunLog) => void;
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
  agentUsage: AgentUsage;
  usage: TokenUsage;
  deadlineMs: number;
  limitReached: AgentLimitReason | null;
  steps: TraceStep[];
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
 * Takes out each item that is not on the menu of its stop's place. Such an item has no price, so
 * the draft would have no cost, and Save would refuse it. The stop stays.
 */
function dropItemsOffMenu(plan: Plan, catalog: PlanCatalog): { plan: Plan; dropped: number } {
  let dropped = 0;
  const days = plan.days.map((day) => ({
    ...day,
    stops: day.stops.map((stop) => {
      const items = stop.items.filter(
        (item) => catalog.menuItem(item.itemId)?.placeId === stop.placeId,
      );
      dropped += stop.items.length - items.length;
      return { ...stop, items };
    }),
  }));
  return { plan: { days }, dropped };
}

interface BestSchedule {
  plan: Plan;
  droppedItems: number;
  /** Violations of `plan`, plus the items that the draft lost. Fewer is better. */
  issueCount: number;
  satisfiesPinRemove: boolean;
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
  private readonly onRunFailed: ((log: PlanAgentRunLog) => void) | undefined;
  private readonly fallback: FakePlanAgent;

  constructor(options: ModelPlanAgentOptions) {
    this.modelClient = options.modelClient;
    this.toolDeps = options.toolDeps;
    this.now = options.now ?? (() => new Date());
    this.onRunLog = options.onRunLog;
    this.onRunFailed = options.onRunFailed;
    this.fallback = new FakePlanAgent(options.toolDeps.places);
  }

  proposePlaces(input: ProposePlacesInput): Promise<ProposePlacesOutput> {
    return this.runPhase(
      'propose_places',
      input.planId,
      input.agentUsage ?? newAgentUsage(),
      (startedAt, agentUsage, steps) => this.runProposal(input, startedAt, agentUsage, steps),
    );
  }

  buildSchedule(input: BuildScheduleInput): Promise<BuildScheduleOutput> {
    return this.runPhase(
      'build_schedule',
      input.planId,
      input.agentUsage ?? newAgentUsage(),
      (startedAt, agentUsage, steps) => this.runSchedule(input, startedAt, agentUsage, steps),
    );
  }

  private async runPhase<T>(
    phase: PlanAgentRunLog['phase'],
    planId: string | undefined,
    agentUsage: AgentUsage,
    run: (startedAt: Date, agentUsage: AgentUsage, steps: TraceStep[]) => Promise<T>,
  ): Promise<T> {
    const startedAt = this.now();
    const steps: TraceStep[] = [];
    try {
      return await run(startedAt, agentUsage, steps);
    } catch (error) {
      // A failed run gives the user no plan, so the SLO counts it. The log keeps the code only.
      this.onRunFailed?.({
        phase,
        startedAt: startedAt.toISOString(),
        durationMs: Math.max(0, this.now().getTime() - startedAt.getTime()),
        model: this.modelClient.model,
        prompts: [],
        toolCalls: [],
        repairRounds: 0,
        blockedViolations: [],
        limitReached: null,
        warnings: [],
        usage: { ...EMPTY_USAGE },
        planId: planId ?? null,
        steps,
        outcome: 'error',
        errorCode: error instanceof ModelClientError ? error.code : 'internal',
      });
      throw error;
    } finally {
      agentUsage.elapsedMs += Math.max(0, this.now().getTime() - startedAt.getTime());
    }
  }

  private async runProposal(
    input: ProposePlacesInput,
    startedAt: Date,
    agentUsage: AgentUsage,
    steps: TraceStep[],
  ): Promise<ProposePlacesOutput> {
    const state: LoopState = {
      messages: [
        {
          role: 'system',
          content: [
            'You are a travel planning assistant for Ho Chi Minh City.',
            'You have at most 12 tool calls total (aim for 2-4 calls so you stay fast and well within the 90s limit).',
            'memberInterests are ALREADY in the user JSON — do NOT call get_profile unless you specifically need visited places.',
            'Use search_places 1-2 times (e.g. limit: 12) with exact types (museum, landmark, religious_site, park_nature, entertainment, art_culture, shopping_mall, market, street_food, restaurant, cafe, nightlife) or interests. If a narrow filter (e.g. shopping_mall in quan-1) returns < 8 places, broaden without districts so you still reach 8-12 places.',
            'Score each candidate 0-10 against member interests and prompt, and write a one-sentence reason grounded in tool data.',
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
      agentUsage,
      usage: { ...EMPTY_USAGE },
      deadlineMs: startedAt.getTime() + MAX_DURATION_MS - agentUsage.elapsedMs,
      limitReached: null,
      steps,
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
    const repairsRemaining = MAX_REPAIR_ROUNDS - agentUsage.repairRounds;

    for (let attempt = 0; attempt <= repairsRemaining; attempt += 1) {
      if (attempt > 0 && this.now().getTime() < state.deadlineMs) {
        repairRounds += 1;
        agentUsage.repairRounds += 1;
        this.recordRepair(state, repairRounds, blockedViolations.at(-1));
      }

      const turn = await this.runTurnWithTools(state, STEP1_TOOLS, toolContext, fullDeps);
      if (turn.kind === 'limit') {
        state.limitReached = turn.reason;
        warnings.push(limitWarning(turn.reason));
        if (
          turn.reason === 'tool_calls' &&
          (bestProposal === null || bestProposal.places.length < 8) &&
          this.now().getTime() < state.deadlineMs
        ) {
          try {
            const finalResp = await this.generateWithinDeadline(state, [
              ...state.messages,
              {
                role: 'user',
                content:
                  'Tool call limit reached. Using ONLY the tool results already in this conversation, return JSON ONLY: {"places":[{"placeId":"...","score":8,"reason":"..."}],"dayFrame":"..."} with 8 to 12 places.',
              },
            ]);
            const recovered = this.parseProposeResponse(finalResp.content, input.catalog);
            if (
              recovered.ok &&
              (bestProposal === null || recovered.output.places.length > bestProposal.places.length)
            ) {
              bestProposal = recovered.output;
            }
          } catch (error) {
            this.recordFinalizationTimeout(error, state, warnings);
          }
        }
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

      if (attempt >= repairsRemaining) {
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
      planId: input.planId ?? null,
      steps: state.steps,
      outcome: 'ok',
      errorCode: null,
    });

    return finalOutput;
  }

  private async runSchedule(
    input: BuildScheduleInput,
    startedAt: Date,
    agentUsage: AgentUsage,
    steps: TraceStep[],
  ): Promise<BuildScheduleOutput> {
    const state: LoopState = {
      messages: [
        {
          role: 'system',
          content: [
            'You are a travel schedule builder for Ho Chi Minh City.',
            'spending, keptPlaceIds, keptPlaces (with openingHours and setting), pinnedPlaceIds, and removedPlaceIds are ALREADY in the user JSON — do NOT call get_profile or search_places.',
            'Step 1: Pick ONLY 2-4 places (1-2 stops per day, always including ALL pinnedPlaceIds) that fit keptPlaces openingHours.',
            'Step 2: Call get_menu ONCE with placeIds: [...] for ONLY those chosen places (NEVER call get_menu individually for all 10+ keptPlaceIds) and get_travel_time in parallel (call get_weather only if hasForecast is true). Aim for <= 5 tool calls total.',
            'Build a valid schedule JSON with days (every date from startDate to endDate needs >= 1 stop), stops (placeId, arrive HH:MM, leave HH:MM with arrive < leave, items: [{memberId, itemId}]).',
            'Every stop must be inside an openingHours interval, consecutive stops must have gap >= motorbike travel time, include ALL pinnedPlaceIds, and NEVER include any removedPlaceIds.',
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
            keptPlaces: input.keptPlaceIds
              .map((id) => input.catalog.place(id))
              .filter((p): p is PlaceRecord => p !== undefined)
              .map((p) => ({
                id: p.id,
                name: p.name,
                type: p.type,
                setting: p.setting,
                openingHours: p.openingHours,
              })),
            pinnedPlaceIds: input.pinnedPlaceIds,
            removedPlaceIds: input.removedPlaceIds,
            spending: input.spending,
            hasForecast: input.forecast !== null,
          }),
        },
      ],
      toolLog: [],
      agentUsage,
      usage: { ...EMPTY_USAGE },
      deadlineMs: startedAt.getTime() + MAX_DURATION_MS - agentUsage.elapsedMs,
      limitReached: null,
      steps,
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
    let best: BestSchedule | null = null;
    let repairRounds = 0;
    const repairsRemaining = MAX_REPAIR_ROUNDS - agentUsage.repairRounds;

    for (let attempt = 0; attempt <= repairsRemaining; attempt += 1) {
      if (attempt > 0 && this.now().getTime() < state.deadlineMs) {
        repairRounds += 1;
        agentUsage.repairRounds += 1;
        this.recordRepair(state, repairRounds, blockedViolations.at(-1));
      }

      const turn = await this.runTurnWithTools(state, PLAN_TOOL_DEFINITIONS, toolContext, fullDeps);
      if (turn.kind === 'limit') {
        state.limitReached = turn.reason;
        warnings.push(limitWarning(turn.reason));
        if (
          turn.reason === 'tool_calls' &&
          (best === null || !best.satisfiesPinRemove || best.issueCount > 0) &&
          this.now().getTime() < state.deadlineMs
        ) {
          try {
            const finalResp = await this.generateWithinDeadline(state, [
              ...state.messages,
              {
                role: 'user',
                content:
                  'Tool call limit reached. Using ONLY the tool results already in this conversation, output your best valid schedule JSON ONLY: {"schedule":{"days":[...]}}.',
              },
            ]);
            const extracted = extractScheduleCandidate(finalResp.content);
            if (extracted.ok) {
              best = this.reviewSchedule(state, extracted.plan, input, best).best;
            }
          } catch (error) {
            this.recordFinalizationTimeout(error, state, warnings);
          }
        }
        break;
      }

      const extracted = extractScheduleCandidate(turn.content);
      if (!extracted.ok) {
        blockedViolations.push(extracted.error);
        if (attempt >= repairsRemaining) {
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

      const review = this.reviewSchedule(state, extracted.plan, input, best);
      best = review.best;
      const allIssues = review.issues;

      if (allIssues.length === 0) {
        break;
      }

      blockedViolations.push(...allIssues);

      if (attempt >= repairsRemaining) {
        state.limitReached = 'repair_rounds';
        warnings.push(limitWarning('repair_rounds'));
        break;
      }

      state.messages.push({
        role: 'user',
        content: `Schedule has issues that must be fixed:\n- ${[...allIssues, ...review.menus].join('\n- ')}\nRepair and return valid JSON.`,
      });
    }

    let finalSchedule: Plan;
    if (best?.satisfiesPinRemove === true) {
      finalSchedule = best.plan;
      if (best.droppedItems > 0) {
        warnings.push(
          `Left out ${best.droppedItems} menu item(s) that are not on the menu of their place.`,
        );
      }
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
      planId: input.planId ?? null,
      steps: state.steps,
      outcome: 'ok',
      errorCode: null,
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
      let response;
      try {
        response = await this.generateWithinDeadline(state, state.messages, tools);
      } catch (error) {
        if (error instanceof ModelClientError && error.code === 'timeout') {
          return { kind: 'limit', reason: 'timeout' };
        }
        throw error;
      }

      if (response.toolCalls.length === 0) {
        state.messages.push({
          role: 'assistant',
          content: response.content,
        });
        return { kind: 'message', content: response.content };
      }

      // Only the calls that ran stay in the conversation, each with its answer. A strict provider
      // refuses a tool call that has no tool message (docs/postmortem/2026-12-15-*.md).
      const executed: ModelToolCall[] = [];
      const answers: ModelMessage[] = [];
      let limit: AgentLimitReason | null = null;
      for (const call of response.toolCalls) {
        if (this.now().getTime() >= state.deadlineMs) {
          limit = 'timeout';
          break;
        }
        if (state.agentUsage.toolCalls >= MAX_TOOL_CALLS) {
          limit = 'tool_calls';
          break;
        }

        state.agentUsage.toolCalls += 1;
        const result = await executePlanTool(call.name, call.arguments, toolContext, toolDeps);
        const entry = state.toolLog.at(-1);
        if (entry !== undefined) {
          state.steps.push({
            kind: 'tool',
            name: entry.tool,
            startedAt: entry.startedAt,
            durationMs: entry.durationMs,
            ok: entry.ok,
            detail: { summary: entry.summary.slice(0, 200) },
          });
        }
        executed.push(call);
        answers.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(result),
        });
      }
      if (executed.length > 0) {
        state.messages.push({ role: 'assistant', content: response.content, toolCalls: executed });
        state.messages.push(...answers);
      }
      if (limit !== null) return { kind: 'limit', reason: limit };
    }
  }

  private async generateWithinDeadline(
    state: LoopState,
    messages: readonly ModelMessage[],
    tools?: readonly ModelToolDefinition[],
  ) {
    const timeoutMs = state.deadlineMs - this.now().getTime();
    if (timeoutMs <= 0) throw new ModelClientError('timeout', limitWarning('timeout'));

    const callStartedAt = this.now();
    let response;
    try {
      response = await this.modelClient.generate({
        messages,
        ...(tools === undefined ? {} : { tools }),
        timeoutMs,
      });
    } catch (error) {
      state.steps.push({
        kind: 'model',
        name: this.modelClient.model,
        startedAt: callStartedAt.toISOString(),
        durationMs: Math.max(0, this.now().getTime() - callStartedAt.getTime()),
        ok: false,
        detail: { errorCode: error instanceof ModelClientError ? error.code : 'internal' },
      });
      throw error;
    }
    const pricing = pricingForModel(response.model) ?? pricingForModel(this.modelClient.model);
    const costUsd =
      response.costUsd ?? (pricing === undefined ? 0 : calculateCostUsd(response.usage, pricing));
    state.steps.push({
      kind: 'model',
      name: response.model,
      startedAt: callStartedAt.toISOString(),
      durationMs: Math.max(0, this.now().getTime() - callStartedAt.getTime()),
      ok: true,
      detail: {
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
        costUsd,
        costSource: response.costUsd === undefined ? 'price-table' : 'provider',
      },
    });
    state.usage = addTokenUsage(state.usage, response.usage);
    if (this.now().getTime() >= state.deadlineMs) {
      throw new ModelClientError('timeout', limitWarning('timeout'));
    }
    return response;
  }

  private recordFinalizationTimeout(error: unknown, state: LoopState, warnings: string[]): void {
    if (error instanceof ModelClientError && error.code === 'timeout') {
      state.limitReached = 'timeout';
      warnings.push(limitWarning('timeout'));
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
      const place = catalog.place(item.placeId);
      if (place === undefined || placeStatus(place) !== 'checked') continue;
      seen.add(item.placeId);
      validPlaces.push({
        placeId: item.placeId,
        reason: item.reason,
        ...(item.score === undefined ? {} : { score: item.score }),
      });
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

  private recordRepair(state: LoopState, round: number, reason: string | undefined): void {
    state.steps.push({
      kind: 'repair',
      name: `repair ${String(round)}`,
      startedAt: this.now().toISOString(),
      durationMs: 0,
      ok: true,
      detail: { round, ...(reason === undefined ? {} : { summary: reason.slice(0, 200) }) },
    });
  }

  private validateWithStep(state: LoopState, plan: Plan, input: BuildScheduleInput) {
    const started = this.now();
    const validation = validatePlan(plan, {
      catalog: input.catalog,
      spending: input.spending,
      forecast: input.forecast,
    });
    state.steps.push({
      kind: 'validator',
      name: 'validate_plan',
      startedAt: started.toISOString(),
      durationMs: Math.max(0, this.now().getTime() - started.getTime()),
      ok: validation.violations.length === 0,
      detail: {
        violations: validation.violations.length,
        rules: [...new Set(validation.violations.map((v) => v.rule))],
      },
    });
    return validation;
  }

  /** Checks one draft of the model, and keeps it if it is better than the best one so far. */
  private reviewSchedule(
    state: LoopState,
    draft: Plan,
    input: BuildScheduleInput,
    best: BestSchedule | null,
  ): { best: BestSchedule; issues: string[]; menus: string[] } {
    const pinRemoveErrors = checkPinRemoveInvariants(
      draft,
      input.pinnedPlaceIds,
      input.removedPlaceIds,
    );
    const { violations } = this.validateWithStep(state, draft, input);
    const { plan, dropped } = dropItemsOffMenu(draft, input.catalog);
    const remaining =
      dropped === 0
        ? violations
        : validatePlan(plan, {
            catalog: input.catalog,
            spending: input.spending,
            forecast: input.forecast,
          }).violations;

    const candidate: BestSchedule = {
      plan,
      droppedItems: dropped,
      issueCount: remaining.length + dropped,
      satisfiesPinRemove: pinRemoveErrors.length === 0,
    };
    const isBetter =
      best === null ||
      (candidate.satisfiesPinRemove && !best.satisfiesPinRemove) ||
      (candidate.satisfiesPinRemove === best.satisfiesPinRemove &&
        candidate.issueCount < best.issueCount);

    // The model cannot call get_menu when the 12 tool calls are used up, so the repair request
    // gives the real menu of each place that had a wrong item.
    const placeIds = new Set(
      violations.flatMap((v) =>
        v.code === 'unknown-item' || v.code === 'item-wrong-place' ? [v.placeId] : [],
      ),
    );
    return {
      best: isBetter ? candidate : best,
      issues: [...pinRemoveErrors, ...violations.map((v) => `${v.rule} (${v.path}): ${v.message}`)],
      menus: [...placeIds].map((placeId) => {
        const items = this.toolDeps
          .menuOf(placeId)
          .map((m) => `${m.itemId} (${m.name}, ${m.priceVnd} VND)`);
        return `Item ids of ${placeId}: ${items.join('; ')}`;
      }),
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
    const candidates = all.filter((p) => placeStatus(p) === 'checked');
    const interestSet = new Set(input.memberInterests);
    const promptRules = extractPromptKeywordRules(input.prompt);
    const scored = [...candidates].sort((a, b) => {
      const aPrompt = promptMatchScore(a, promptRules);
      const bPrompt = promptMatchScore(b, promptRules);
      if (aPrompt !== bPrompt) return bPrompt - aPrompt;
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
    const orderedIds = [...pinned, ...others];

    const dates = enumerateTripDates(input.trip.startDate, input.trip.endDate);
    const dayStops = new Map<string, PlanStop[]>(dates.map((d) => [d, []]));
    const daySlotCursor = new Map<string, number>(dates.map((d) => [d, 0]));
    const placedIds = new Set<string>();

    // Pass 1: Ensure every day gets at least 1 valid stop (prioritizing pinned places).
    for (const date of dates) {
      const candidate = orderedIds.find((id) => {
        if (placedIds.has(id)) return false;
        return pickNextSlotForPlace(input.catalog, input.catalog.place(id), date, 0, null) !== null;
      });
      if (candidate !== undefined) {
        const slot = pickNextSlotForPlace(
          input.catalog,
          input.catalog.place(candidate),
          date,
          0,
          null,
        );
        if (slot !== null) {
          dayStops.get(date)?.push({
            placeId: candidate,
            arrive: slot.arrive,
            leave: slot.leave,
            items: [],
          });
          daySlotCursor.set(date, slot.nextIndex);
          placedIds.add(candidate);
        }
      }
    }

    // Pass 2: Place any remaining pinned places, then optional stops across days without V2/V3 conflicts.
    for (const placeId of orderedIds) {
      if (placedIds.has(placeId)) continue;
      const isPinned = pinnedSet.has(placeId);
      let placed = false;
      for (const date of dates) {
        const stops = dayStops.get(date);
        if (stops === undefined) continue;
        if (!isPinned && stops.length >= 2) continue;
        const startIndex = daySlotCursor.get(date) ?? 0;
        const prevStop = stops.at(-1) ?? null;
        const slot = pickNextSlotForPlace(
          input.catalog,
          input.catalog.place(placeId),
          date,
          startIndex,
          prevStop,
        );
        if (slot !== null) {
          stops.push({ placeId, arrive: slot.arrive, leave: slot.leave, items: [] });
          daySlotCursor.set(date, slot.nextIndex);
          placedIds.add(placeId);
          placed = true;
          break;
        }
      }
      if (!placed && isPinned) {
        const firstDate = dates[0] ?? input.trip.startDate;
        const fallbackSlot = pickSlotForPlace(input.catalog.place(placeId), firstDate, 0);
        dayStops.get(firstDate)?.push({
          placeId,
          arrive: fallbackSlot.arrive,
          leave: fallbackSlot.leave,
          items: [],
        });
        placedIds.add(placeId);
      }
    }

    // Fallback: never return a 0-stop schedule when there is at least one kept place.
    const hasAnyStop = dates.some((date) => (dayStops.get(date)?.length ?? 0) > 0);
    if (!hasAnyStop && orderedIds.length > 0) {
      let chosenDate = dates[0] ?? input.trip.startDate;
      let chosenPlaceId = orderedIds[0];
      outer: for (const placeId of orderedIds) {
        const place = input.catalog.place(placeId);
        if (place?.openingHours == null) continue;
        for (const date of dates) {
          const weekday = weekdayOfDayNumber(dayNumberOf(date));
          if (place.openingHours[weekday].length > 0) {
            chosenDate = date;
            chosenPlaceId = placeId;
            break outer;
          }
        }
      }
      if (chosenPlaceId !== undefined) {
        const fallbackSlot = pickSlotForPlace(input.catalog.place(chosenPlaceId), chosenDate, 0);
        dayStops.get(chosenDate)?.push({
          placeId: chosenPlaceId,
          arrive: fallbackSlot.arrive,
          leave: fallbackSlot.leave,
          items: [],
        });
      }
    }

    return Promise.resolve({
      schedule: {
        days: dates.map((date) => ({ date, stops: dayStops.get(date) ?? [] })),
      },
      warnings: [],
    });
  }
}

const SLOT_HOURS: readonly { arrive: string; leave: string }[] = [
  { arrive: '09:00', leave: '10:00' },
  { arrive: '10:30', leave: '11:30' },
  { arrive: '14:00', leave: '15:00' },
  { arrive: '15:30', leave: '16:30' },
  { arrive: '18:00', leave: '19:00' },
  { arrive: '19:30', leave: '20:30' },
  { arrive: '21:00', leave: '22:00' },
  { arrive: '22:30', leave: '23:30' },
  { arrive: '23:30', leave: '00:30' },
];

function formatMinuteOfDay(minute: number): string {
  const wrapped = ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function enumerateTripDates(startDate: string, endDate: string): string[] {
  const startDay = dayNumberOf(startDate);
  const endDay = dayNumberOf(endDate);
  const dates: string[] = [];
  const count = Math.max(1, endDay - startDay + 1);
  for (let i = 0; i < count; i += 1) {
    dates.push(dateOfDayNumber(startDay + i));
  }
  return dates;
}

function pickNextSlotForPlace(
  catalog: PlanCatalog,
  place: PlaceRecord | undefined,
  date: string,
  startIndex: number,
  prevStop: PlanStop | null,
): { arrive: string; leave: string; nextIndex: number } | null {
  if (place?.openingHours == null) return null;
  const minArriveMin =
    prevStop === null
      ? -Infinity
      : stopEndMinute(date, prevStop.arrive, prevStop.leave) +
        (catalog.travelTime(prevStop.placeId, place.id)?.minutes ?? 30);

  for (let i = startIndex; i < SLOT_HOURS.length; i += 1) {
    const slot = SLOT_HOURS[i];
    if (slot === undefined) continue;
    const start = stopStartMinute(date, slot.arrive);
    const end = stopEndMinute(date, slot.arrive, slot.leave);
    if (start < minArriveMin) continue;
    if (isInsideOpeningHours(place.openingHours, start, end)) {
      return { arrive: slot.arrive, leave: slot.leave, nextIndex: i + 1 };
    }
  }
  return null;
}

function pickSlotForPlace(
  place: PlaceRecord | undefined,
  date: string,
  index: number,
): { arrive: string; leave: string } {
  const defaultSlot = SLOT_HOURS[index % SLOT_HOURS.length] ?? { arrive: '09:00', leave: '10:00' };
  if (place?.openingHours == null) return defaultSlot;
  for (const slot of SLOT_HOURS.slice(index)) {
    const start = stopStartMinute(date, slot.arrive);
    const end = stopEndMinute(date, slot.arrive, slot.leave);
    if (isInsideOpeningHours(place.openingHours, start, end)) {
      return slot;
    }
  }
  const weekday = weekdayOfDayNumber(dayNumberOf(date));
  const firstInterval = place.openingHours[weekday][0];
  if (firstInterval !== undefined) {
    const openMin = clockToMinute(firstInterval.open);
    const rawCloseMin = clockToMinute(firstInterval.close);
    const closeMin = rawCloseMin <= openMin ? rawCloseMin + MINUTES_PER_DAY : rawCloseMin;
    const duration = Math.min(60, closeMin - openMin);
    if (duration > 0) {
      return {
        arrive: formatMinuteOfDay(openMin),
        leave: formatMinuteOfDay(openMin + duration),
      };
    }
  }
  return defaultSlot;
}

interface PromptKeywordRule {
  types: readonly string[];
  interests: readonly string[];
}

const KEYWORD_GROUPS: readonly {
  patterns: readonly string[];
  types: readonly string[];
  interests: readonly string[];
}[] = [
  {
    patterns: ['trung tam thuong mai', 'mall'],
    types: ['shopping_mall'],
    interests: ['shopping'],
  },
  {
    patterns: ['mua sam', 'shopping'],
    types: ['shopping_mall', 'market'],
    interests: ['shopping'],
  },
  {
    patterns: ['cho ', 'cho ben thanh', 'cho lon', 'market'],
    types: ['market'],
    interests: ['shopping', 'local_life'],
  },
  {
    patterns: ['ca phe', 'cafe', 'coffee', 'tra'],
    types: ['cafe'],
    interests: ['cafe'],
  },
  {
    patterns: ['bao tang', 'museum', 'lich su', 'di tich'],
    types: ['museum', 'landmark'],
    interests: ['history', 'culture'],
  },
  {
    patterns: ['am thuc', 'nha hang', 'an uong', 'an vat', 'street food', 'food'],
    types: ['restaurant', 'street_food'],
    interests: ['food', 'street_food'],
  },
  {
    patterns: ['cong vien', 'thien nhien', 'park', 'nature'],
    types: ['park_nature'],
    interests: ['nature'],
  },
  {
    patterns: ['chua', 'nha tho', 'den', 'tam linh', 'religion'],
    types: ['religious_site'],
    interests: ['religion'],
  },
  {
    patterns: ['bar', 've dem', 'nightlife'],
    types: ['nightlife'],
    interests: ['nightlife'],
  },
  {
    patterns: ['nghe thuat', 'show', 'workshop', 'art'],
    types: ['art_culture'],
    interests: ['art'],
  },
  {
    patterns: ['giai tri', 'vui choi', 'entertainment'],
    types: ['entertainment'],
    interests: ['entertainment'],
  },
];

function extractPromptKeywordRules(prompt: string | null): PromptKeywordRule[] {
  if (prompt === null || prompt.trim() === '') return [];
  const folded = foldText(prompt);
  const rules: PromptKeywordRule[] = [];
  for (const group of KEYWORD_GROUPS) {
    if (group.patterns.some((p) => folded.includes(p))) {
      rules.push({ types: group.types, interests: group.interests });
    }
  }
  return rules;
}

function promptMatchScore(place: PlaceRecord, rules: readonly PromptKeywordRule[]): number {
  let score = 0;
  for (const rule of rules) {
    if (rule.types.includes(place.type)) score += 3;
    if (place.interests.some((i) => rule.interests.includes(i))) score += 1;
  }
  return score;
}
