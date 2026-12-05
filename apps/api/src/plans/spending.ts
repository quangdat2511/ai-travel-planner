import { z } from 'zod';
import { ID_PATTERN } from '../places/catalog.js';
import { compareCodePoints } from '../places/text.js';

// Who pays, and the limits of the plan. These values come from the group and the user's
// request, never from the model (CLAUDE.md, Never: "Never read a user id, member id or group id
// from the arguments that the model gives a tool"). The validator only reads this object.

export const MAX_VND = Number.MAX_SAFE_INTEGER;

const idSchema = z
  .string()
  .regex(ID_PATTERN, 'must be an id of 1 to 64 characters from a-z, 0-9 and -');
const vndSchema = z.int().min(0).max(MAX_VND);

export const soloSpendingSchema = z
  .object({
    kind: z.literal('solo'),
    /** The one traveler of the plan. */
    memberId: idSchema,
    /** The amount that this traveler may spend, in whole dong. */
    budgetVnd: vndSchema,
  })
  .strict();

export const groupSpendingSchema = z
  .object({
    kind: z.literal('group'),
    /**
     * The total that the whole group may spend, in whole dong. `null` means that the group has not
     * set a total yet, as `docs/contract/groups.md` allows; then only the member caps apply.
     */
    totalVnd: vndSchema.nullable(),
    /**
     * The cap that each member set for themselves, in whole dong. Every member of the group has
     * an entry; `null` means that the member set no cap. The validator applies the lowest cap to
     * every member, as the PA#3 rubric tells.
     */
    capsVnd: z.record(idSchema, vndSchema.nullable()),
  })
  .strict()
  .refine((group) => Object.keys(group.capsVnd).length > 0, {
    path: ['capsVnd'],
    message: 'must name at least one member',
  });

export const spendingLimitsSchema = z.discriminatedUnion('kind', [
  soloSpendingSchema,
  groupSpendingSchema,
]);

export type SoloSpending = z.infer<typeof soloSpendingSchema>;
export type GroupSpending = z.infer<typeof groupSpendingSchema>;
export type SpendingLimits = z.infer<typeof spendingLimitsSchema>;

export class PlanContextError extends Error {
  override readonly name = 'PlanContextError';
}

/** Reads the limits that the backend built from the session and the group. Throws on a bug. */
export function readSpendingLimits(value: unknown): SpendingLimits {
  const result = spendingLimitsSchema.safeParse(value);
  if (result.success) return result.data;
  const detail = result.error.issues
    .map((issue) => `${issue.path.join('.') || 'spending'}: ${issue.message}`)
    .join('; ');
  throw new PlanContextError(`the spending limits are invalid: ${detail}`);
}

/** The members of the plan, in code point order so that a result is stable. */
export function memberIdsOf(spending: SpendingLimits): readonly string[] {
  if (spending.kind === 'solo') return [spending.memberId];
  return Object.keys(spending.capsVnd).sort(compareCodePoints);
}

/**
 * The per-member limit of a group: one number, the lowest cap that a member set. `null` means
 * that no member set a cap, so only the group total applies. A solo plan uses its one amount.
 */
export function lowestCapVnd(spending: SpendingLimits): number | null {
  if (spending.kind === 'solo') return spending.budgetVnd;
  const caps = Object.values(spending.capsVnd).filter(
    (cap): cap is number => typeof cap === 'number',
  );
  return caps.length === 0 ? null : Math.min(...caps);
}

/** The total that the whole group may spend: the solo amount, or the group total if it has one. */
export function totalLimitVnd(spending: SpendingLimits): number | null {
  return spending.kind === 'solo' ? spending.budgetVnd : spending.totalVnd;
}
