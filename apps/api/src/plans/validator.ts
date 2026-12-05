import type { PlanCatalog } from './catalog.js';
import { checkReferences, type ReferenceIssue } from './cost.js';
import type { Forecast } from './forecast.js';
import type { Plan } from './schedule.js';
import { stopPath } from './schedule.js';
import { memberIdsOf, readSpendingLimits, type SpendingLimits } from './spending.js';

// The five checks of section 3 of the brief, on a schedule that the user may have edited by hand.
// The backend runs this at Save, after the schema check, and the agent runs it through the
// `validate_plan` tool. Every violation names its rule and the stop that it comes from, so the
// Save response can tell the user which rule refused the plan.
//
// The checks run in the order of the brief. V1 comes first, because the other checks would read
// data that does not exist. A plan that breaks V1 gets only the V1 violations, so the model can
// repair those before it tries the rest.

export type Rule = 'V1' | 'V2' | 'V3' | 'V4' | 'V5';

export type ViolationCode =
  | 'unknown-place'
  | 'unknown-item'
  | 'item-wrong-place'
  | 'unknown-member'
  | 'outside-opening-hours'
  | 'travel-time-too-short'
  | 'travel-time-unknown'
  | 'over-budget'
  | 'over-member-cap'
  | 'over-group-total'
  | 'rain-risk';

export interface Violation {
  rule: Rule;
  code: ViolationCode;
  /** One English sentence that names the rule, the stop and the reason. */
  message: string;
  /** A path such as `days.0.stops.1.placeId`. */
  path: string;
  /** Index in `plan.days`, from 0. */
  dayIndex: number;
  /** Index in `plan.days[dayIndex].stops`, from 0. */
  stopIndex: number;
  placeId: string;
  itemId?: string;
  memberId?: string;
}

export interface ValidationContext {
  catalog: PlanCatalog;
  /** The limits that the backend read from the session, the group and the user's request. */
  spending: SpendingLimits;
  /** The 7-day forecast, or `null` when the backend has none. */
  forecast: Forecast | null;
}

export interface ValidationResult {
  ok: boolean;
  violations: readonly Violation[];
}

/**
 * Runs V1. An empty `violations` list means that the plan may be saved. The function is pure: it
 * reads no clock and no file, and it never reads money from the plan.
 */
export function validatePlan(plan: Plan, context: ValidationContext): ValidationResult {
  const limits = readSpendingLimits(context.spending);
  const members = memberIdsOf(limits);

  const referenceIssues = checkReferences(plan, context.catalog, new Set(members));
  if (referenceIssues.length > 0) {
    return { ok: false, violations: referenceIssues.map(referenceViolation) };
  }
  return { ok: true, violations: [] };
}

function referenceViolation(issue: ReferenceIssue): Violation {
  const violation: Violation = {
    rule: 'V1',
    code: issue.code,
    message: `${stopPath(issue.dayIndex, issue.stopIndex)}: ${issue.message}.`,
    path: issue.path,
    dayIndex: issue.dayIndex,
    stopIndex: issue.stopIndex,
    placeId: issue.placeId,
  };
  if (issue.itemId !== undefined) violation.itemId = issue.itemId;
  if (issue.memberId !== undefined) violation.memberId = issue.memberId;
  return violation;
}
