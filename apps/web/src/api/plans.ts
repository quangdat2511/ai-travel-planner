import { apiRequest } from './client.js';
import { ApiProblemError } from './problem.js';

export interface Trip {
  id: string;
  groupId: string;
  title: string;
  startDate: string;
  endDate: string;
  createdBy: string;
  createdAt: string;
}

export interface ProposedPlace {
  placeId: string;
  reason: string;
  score?: number;
}

export interface PlanItem {
  memberId: string;
  itemId: string;
}

export interface PlanStop {
  placeId: string;
  arrive: string;
  leave: string;
  items: PlanItem[];
}

export interface PlanDay {
  date: string;
  stops: PlanStop[];
}

export interface PlanSchedule {
  days: PlanDay[];
}

export interface MemberCost {
  memberId: string;
  totalVnd: number;
}

export interface StopCost {
  dayIndex: number;
  stopIndex: number;
  date: string;
  placeId: string;
  perMember: MemberCost[];
  totalVnd: number;
}

export interface CostBreakdown {
  perMember: MemberCost[];
  totalVnd: number;
  stops: StopCost[];
}

export type PlanStatus = 'proposed' | 'draft' | 'saved';

/** `agent`: the agent proposes places and builds the schedule. `manual`: the user builds it. */
export type PlanMode = 'agent' | 'manual';

export interface Plan {
  id: string;
  tripId: string;
  groupId: string;
  createdBy: string;
  status: PlanStatus;
  mode: PlanMode;
  /** 1 at creation. Each write adds 1. An edit sends the revision that it started from. */
  revision: number;
  /** The member whose write made the current revision. */
  updatedBy: string;
  prompt: string | null;
  proposedPlaces: ProposedPlace[];
  dayFrame: string | null;
  pinnedPlaceIds: string[];
  removedPlaceIds: string[];
  schedule: PlanSchedule | null;
  cost: CostBreakdown | null;
  warnings: string[];
  createdAt: string;
  updatedAt: string;
  savedAt: string | null;
}

export type BudgetMode = 'group' | 'personal';

export interface PlanRequestPromptInput {
  startTime: string;
  endTime: string;
  startPoint: string;
  budgetMode: BudgetMode;
  budgetAmountVnd: number | null;
  notes: string;
}

/**
 * Composes the structured planning form fields into the contract's `prompt` string (<= 1000 chars)
 * so no unknown fields are sent to `POST /v1/trips/{tripId}/plans`.
 */
export function buildPlanPrompt(input: PlanRequestPromptInput): string | undefined {
  const parts: string[] = [];
  const startTime = input.startTime.trim();
  const endTime = input.endTime.trim();
  if (startTime !== '' || endTime !== '') {
    parts.push(`Khung giờ: ${startTime || '08:00'}–${endTime || '21:00'}`);
  }
  const startPoint = input.startPoint.trim();
  if (startPoint !== '') {
    parts.push(`Xuất phát: ${startPoint}`);
  }
  const budgetLabel = input.budgetMode === 'personal' ? 'Ngân sách cá nhân' : 'Ngân sách nhóm';
  if (input.budgetAmountVnd !== null && Number.isFinite(input.budgetAmountVnd)) {
    parts.push(`${budgetLabel}: ${input.budgetAmountVnd.toLocaleString('vi-VN')} ₫`);
  } else {
    parts.push(`Chế độ: ${budgetLabel}`);
  }
  const notes = input.notes.trim();
  if (notes !== '') {
    parts.push(`Yêu cầu: ${notes}`);
  }
  if (parts.length === 0) return undefined;
  const combined = parts.join('. ');
  return combined.length > 1000 ? combined.slice(0, 1000) : combined;
}

export async function listTrips(groupId: string, signal?: AbortSignal): Promise<Trip[]> {
  const res = await apiRequest<{ items: Trip[] }>(
    `/v1/groups/${encodeURIComponent(groupId)}/trips`,
    signal === undefined ? {} : { signal },
  );
  return res.items;
}

export async function createTrip(
  groupId: string,
  input: { title: string; startDate: string; endDate: string },
): Promise<Trip> {
  return apiRequest<Trip>(`/v1/groups/${encodeURIComponent(groupId)}/trips`, {
    method: 'POST',
    body: {
      title: input.title,
      startDate: input.startDate,
      endDate: input.endDate,
    },
  });
}

export async function getTrip(tripId: string, signal?: AbortSignal): Promise<Trip> {
  return apiRequest<Trip>(
    `/v1/trips/${encodeURIComponent(tripId)}`,
    signal === undefined ? {} : { signal },
  );
}

export async function listPlans(tripId: string, signal?: AbortSignal): Promise<Plan[]> {
  const res = await apiRequest<{ items: Plan[] }>(
    `/v1/trips/${encodeURIComponent(tripId)}/plans`,
    signal === undefined ? {} : { signal },
  );
  return res.items;
}

export async function startPlan(
  tripId: string,
  input: { prompt?: string; mode?: PlanMode },
  idempotencyKey?: string,
): Promise<Plan> {
  const body: Record<string, unknown> = {};
  if (input.prompt !== undefined && input.prompt.trim() !== '') {
    body.prompt = input.prompt.trim();
  }
  if (input.mode === 'manual') body.mode = 'manual';
  const headers: Record<string, string> = {};
  if (idempotencyKey !== undefined && idempotencyKey !== '') {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return apiRequest<Plan>(`/v1/trips/${encodeURIComponent(tripId)}/plans`, {
    method: 'POST',
    body,
    headers,
  });
}

export async function getPlan(planId: string, signal?: AbortSignal): Promise<Plan> {
  return apiRequest<Plan>(
    `/v1/plans/${encodeURIComponent(planId)}`,
    signal === undefined ? {} : { signal },
  );
}

export async function confirmPlaces(
  planId: string,
  input: { pinnedPlaceIds: string[]; removedPlaceIds: string[] },
): Promise<Plan> {
  return apiRequest<Plan>(`/v1/plans/${encodeURIComponent(planId)}/confirm-places`, {
    method: 'POST',
    body: {
      pinnedPlaceIds: input.pinnedPlaceIds,
      removedPlaceIds: input.removedPlaceIds,
    },
  });
}

export async function editPlan(
  planId: string,
  schedule: PlanSchedule,
  revision?: number,
): Promise<Plan> {
  return apiRequest<Plan>(`/v1/plans/${encodeURIComponent(planId)}`, {
    method: 'PUT',
    body: revision === undefined ? { schedule } : { schedule, revision },
  });
}

/** The newest plan in a `409 edit-conflict`, or null for any other error. */
export function conflictPlanOf(error: unknown): Plan | null {
  if (!(error instanceof ApiProblemError) || error.kind !== 'editConflict') return null;
  const current = error.problem.currentPlan;
  return typeof current === 'object' && current !== null ? (current as Plan) : null;
}

export async function savePlan(planId: string, schedule?: PlanSchedule): Promise<Plan> {
  return apiRequest<Plan>(`/v1/plans/${encodeURIComponent(planId)}/save`, {
    method: 'POST',
    body: schedule === undefined ? {} : { schedule },
  });
}
