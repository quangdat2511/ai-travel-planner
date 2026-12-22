// The steps of one agent run, for the trace page (docs/contract/ops.md, section 4).
// A step holds ids, names, counts and durations only: never a prompt, a name or an email address.

export type TraceStepKind = 'model' | 'tool' | 'repair' | 'validator';

export interface TraceStep {
  kind: TraceStepKind;
  /** The model id, the tool name, `repair 1`, or `validate_plan`. */
  name: string;
  startedAt: string;
  durationMs: number;
  /** For a tool: the arguments had the right structure and the tool answered. */
  ok: boolean;
  detail: TraceStepDetail;
}

export interface TraceStepDetail {
  inputTokens?: number;
  outputTokens?: number;
  /** What the provider reported for the call, or the price table when it reported nothing. */
  costUsd?: number;
  costSource?: 'provider' | 'price-table';
  /** The code of a failed model call: timeout, http_error, invalid_response and so on. */
  errorCode?: string;
  summary?: string;
  round?: number;
  violations?: number;
  rules?: readonly string[];
}

export type RunPhase = 'propose_places' | 'build_schedule' | 'save';

export type RunOutcome = 'ok' | 'limit' | 'error';

export type RunLimit = 'tool_calls' | 'timeout' | 'repair_rounds';

/** One request that the user waited for: an agent phase, or a Save. */
export interface RunRecord {
  runId: string;
  planId: string;
  phase: RunPhase;
  /** `agent` for the two agent phases. For a Save, the mode of the plan. */
  mode: 'agent' | 'manual';
  startedAt: string;
  durationMs: number;
  model: string | null;
  outcome: RunOutcome;
  errorCode: string | null;
  limitReached: RunLimit | null;
  toolCalls: number;
  toolCallsOk: number;
  repairRounds: number;
  blockedViolations: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  steps: readonly TraceStep[];
}
