import type { PlanCatalog } from '../../src/plans/catalog.js';
import type { Forecast } from '../../src/plans/forecast.js';
import type { Plan } from '../../src/plans/schedule.js';
import type { SpendingLimits } from '../../src/plans/spending.js';
import { validatePlan, type ValidationResult, type Violation } from '../../src/plans/validator.js';

/** Runs the validator with the context that a test usually needs. */
export function validateWith(
  plan: Plan,
  spending: SpendingLimits,
  catalog: PlanCatalog,
  forecast: Forecast | null = null,
): ValidationResult {
  return validatePlan(plan, { catalog, spending, forecast });
}

/** The one violation that a test expects, or an error that shows what came back instead. */
export function onlyViolation(violations: readonly Violation[]): Violation {
  if (violations.length !== 1) {
    throw new Error(
      `expected one violation, got ${violations.length}: ${JSON.stringify(violations)}`,
    );
  }
  const violation = violations[0];
  if (violation === undefined) throw new Error('expected one violation');
  return violation;
}
