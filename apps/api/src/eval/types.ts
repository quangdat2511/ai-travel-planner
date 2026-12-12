import { z } from 'zod';
import { dayNumberOf } from '../plans/time.js';

export const INDIVIDUAL_MEMBER = 'me';

const clockSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'must be HH:MM from 00:00 to 24:00');

export function clockToMinutes(clock: string): number {
  if (clock === '24:00') return 1440;
  const [hoursText, minutesText] = clock.split(':');
  return Number(hoursText) * 60 + Number(minutesText);
}

export const evalStopItemSchema = z
  .object({
    item: z.string().min(1),
    qty: z.int().min(1).optional(),
    for: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.for !== undefined && new Set(val.for).size !== val.for.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['for'],
        message: 'must not list a member twice',
      });
    }
  });

export type EvalStopItem = z.infer<typeof evalStopItemSchema>;

export const evalStopSchema = z
  .object({
    date: z.iso.date(),
    place: z.string().min(1),
    start: clockSchema,
    end: clockSchema,
    items: z.array(evalStopItemSchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (clockToMinutes(val.start) >= clockToMinutes(val.end)) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: `end (${val.end}) must be after start (${val.start})`,
      });
    }
  });

export type EvalStop = z.infer<typeof evalStopSchema>;

const evalGroupMemberSchema = z.object({
  id: z.string().min(1),
  cap: z.int().min(0).nullable().optional(),
});

const evalBudgetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('individual'),
    amount: z.int().min(0),
  }),
  z.object({
    kind: z.literal('group'),
    total: z.int().min(0),
    members: z.array(evalGroupMemberSchema).min(1),
  }),
]);

export const evalRequestSchema = z
  .object({
    id: z.string().min(1),
    asOf: z.iso.date(),
    dates: z.array(z.iso.date()).min(1),
    hours: z.object({
      from: clockSchema,
      to: clockSchema,
    }),
    startingPoint: z.string().min(1),
    budget: evalBudgetSchema,
    interests: z.record(z.string().min(1), z.array(z.string().min(1))),
  })
  .superRefine((val, ctx) => {
    if (new Set(val.dates).size !== val.dates.length) {
      ctx.addIssue({ code: 'custom', path: ['dates'], message: 'dates must be unique' });
    }
    const asOfDay = dayNumberOf(val.asOf);
    if (val.dates.some((d) => dayNumberOf(d) < asOfDay)) {
      ctx.addIssue({ code: 'custom', path: ['dates'], message: 'a date comes before asOf' });
    }
    if (clockToMinutes(val.hours.from) >= clockToMinutes(val.hours.to)) {
      ctx.addIssue({ code: 'custom', path: ['hours'], message: 'from must be before to' });
    }
    if (val.budget.kind === 'group') {
      const ids = val.budget.members.map((m) => m.id);
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['budget', 'members'],
          message: 'member ids must be unique',
        });
      }
    }
  });

export type EvalRequest = z.infer<typeof evalRequestSchema>;

export interface EvalMember {
  id: string;
  cap: number | null;
}

export function membersOfRequest(req: EvalRequest): readonly EvalMember[] {
  if (req.budget.kind === 'individual') {
    return [{ id: INDIVIDUAL_MEMBER, cap: null }];
  }
  return req.budget.members.map((m) => ({ id: m.id, cap: m.cap ?? null }));
}

export interface EvalPlanOutput {
  requestId: string;
  stops: readonly EvalStop[];
  perPersonCost: Record<string, number>;
  toolCalls: number;
  seconds: number;
}

export interface EvalToolLogLine {
  requestId: string;
  seq: number;
  tool: string;
  args: unknown;
}

export function parseEvalRequestsJsonl(text: string): EvalRequest[] {
  const requests: EvalRequest[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  lines.forEach((raw, index) => {
    const trimmed = raw.trim();
    if (trimmed === '') return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`requests line ${index + 1}: invalid JSON (${message})`, { cause: error });
    }
    const parsed = evalRequestSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`)
        .join('; ');
      throw new Error(`requests line ${index + 1}: ${detail}`);
    }
    if (seen.has(parsed.data.id)) {
      throw new Error(`requests line ${index + 1}: duplicate request id ${parsed.data.id}`);
    }
    seen.add(parsed.data.id);
    requests.push(parsed.data);
  });
  if (requests.length === 0) {
    throw new Error('requests file contains no requests');
  }
  return requests;
}
