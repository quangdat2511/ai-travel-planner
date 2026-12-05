import { z } from 'zod';
import { ID_PATTERN } from '../places/catalog.js';

// The schedule that the model proposes, that the user edits by hand, and that Save validates.
// The shape is deliberately strict: an unknown field is an error, so a model cannot smuggle a
// price or a user id into a plan. Money is never a field of a plan; `compute_cost` reads the
// menu of the dataset (data/README.md, "Lưu ý khi tính tiền").
//
// The class publishes `travel-eval/README.md` on 7 Dec 2026. Until then this is the internal
// shape, and the CLI/eval adapter (#17) is the one place that maps a `plans.jsonl` record to it.

export const MAX_DAYS = 31;
export const MAX_STOPS_PER_DAY = 20;
export const MAX_ITEMS_PER_STOP = 100;

const idSchema = z
  .string()
  .regex(ID_PATTERN, 'must be an id of 1 to 64 characters from a-z, 0-9 and -');

const clockSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM from 00:00 to 23:59');

export const planItemSchema = z
  .object({
    /** The member who pays for the item. It is an id of the group, never a name or an email. */
    memberId: idSchema,
    /** An item of the menu of the stop's place. `compute_cost` takes its price from the dataset. */
    itemId: idSchema,
  })
  .strict();

export type PlanItem = z.infer<typeof planItemSchema>;

export const planStopSchema = z
  .object({
    placeId: idSchema,
    /** City time of the arrival. */
    arrive: clockSchema,
    /**
     * City time of the departure. A value not later than `arrive` is on the next day, so a stop
     * can use the overnight interval of the dataset, such as `14:00` to `02:00`.
     */
    leave: clockSchema,
    items: z.array(planItemSchema).max(MAX_ITEMS_PER_STOP),
  })
  .strict()
  .superRefine((stop, ctx) => {
    if (stop.leave === stop.arrive) {
      ctx.addIssue({
        code: 'custom',
        path: ['leave'],
        message: 'must differ from arrive, because a stop of zero minutes is not a visit',
      });
    }
  });

export type PlanStop = z.infer<typeof planStopSchema>;

export const planDaySchema = z
  .object({
    date: z.iso.date(),
    stops: z.array(planStopSchema).max(MAX_STOPS_PER_DAY),
  })
  .strict();

export type PlanDay = z.infer<typeof planDaySchema>;

export const planSchema = z
  .object({
    days: z.array(planDaySchema).min(1).max(MAX_DAYS),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const dates = new Set<string>();
    plan.days.forEach((day, index) => {
      if (dates.has(day.date)) {
        ctx.addIssue({
          code: 'custom',
          path: ['days', index, 'date'],
          message: `repeats ${day.date}; a schedule has one entry for each date`,
        });
      }
      dates.add(day.date);
    });
    if (plan.days.every((day) => day.stops.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['days'],
        message: 'must hold at least one stop',
      });
    }
  });

export type Plan = z.infer<typeof planSchema>;

/** The path of a stop inside a plan, for a problem details entry or a tool error. */
export function stopPath(dayIndex: number, stopIndex: number): string {
  return `days[${dayIndex}].stops[${stopIndex}]`;
}

export interface PlanParseIssue {
  /** A path such as `days.0.stops.1.arrive`; `plan` when the whole value is wrong. */
  path: string;
  message: string;
}

export type PlanParseResult =
  { ok: true; plan: Plan } | { ok: false; issues: readonly PlanParseIssue[] };

/** Parses untrusted input (model output, a request body) without throwing. */
export function parsePlan(value: unknown): PlanParseResult {
  const result = planSchema.safeParse(value);
  if (result.success) return { ok: true, plan: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.length === 0 ? 'plan' : issue.path.join('.'),
      message: issue.message,
    })),
  };
}
