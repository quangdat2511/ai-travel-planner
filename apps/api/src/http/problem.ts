import type { Response } from 'express';

// Problem details (RFC 9457). The table is section 2 of docs/contract/get-places.md, of
// docs/contract/auth.md and of docs/contract/groups.md.
export const PROBLEM_TYPE_BASE = 'https://ai-travel-planner.example/problems/';

export const PROBLEMS = {
  validation: { status: 400, title: 'Invalid request' },
  'invalid-cursor': { status: 400, title: 'Invalid cursor' },
  unauthenticated: { status: 401, title: 'Sign-in required' },
  forbidden: { status: 403, title: 'Not allowed' },
  'group-not-found': { status: 404, title: 'Group not found' },
  'not-found': { status: 404, title: 'Not found' },
  'method-not-allowed': { status: 405, title: 'Method not allowed' },
  internal: { status: 500, title: 'Internal error' },
  'invalid-credentials': { status: 401, title: 'Wrong email or password' },
  'invalid-current-password': { status: 401, title: 'Wrong current password' },
  'invalid-reset-token': { status: 400, title: 'Invalid reset link' },
  'password-recovery-unavailable': { status: 503, title: 'Password recovery unavailable' },
  'email-taken': { status: 409, title: 'Email already used' },
  'invite-not-found': { status: 404, title: 'Invite not found' },
  'trip-not-found': { status: 404, title: 'Trip not found' },
  'plan-not-found': { status: 404, title: 'Plan not found' },
  'invalid-plan-state': { status: 409, title: 'Invalid plan state' },
  'invalid-post-state': { status: 409, title: 'Invalid post state' },
  'edit-conflict': { status: 409, title: 'Edit conflict' },
  'plan-invalid': { status: 422, title: 'Plan breaks a rule' },
  'check-in-required': { status: 403, title: 'Check-in required' },
  'rate-limited': { status: 429, title: 'Too many requests' },
  'model-unavailable': { status: 503, title: 'Model unavailable' },
} as const;

export type ProblemSlug = keyof typeof PROBLEMS;

export interface ParameterError {
  parameter: string;
  detail: string;
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail: string;
  errors?: ParameterError[];
  /** `edit-conflict` only: the plan as it is now (docs/contract/plans.md, section 5.8). */
  currentPlan?: unknown;
}

export const INTERNAL_DETAIL = 'Something went wrong on our side. Try again later.';

export function problem(slug: ProblemSlug, detail: string, errors?: ParameterError[]): Problem {
  const { status, title } = PROBLEMS[slug];
  const body: Problem = { type: PROBLEM_TYPE_BASE + slug, title, status, detail };
  if (errors !== undefined) body.errors = errors;
  return body;
}

export function sendProblem(
  res: Response,
  slug: ProblemSlug,
  detail: string,
  errors?: ParameterError[],
  extra?: Pick<Problem, 'currentPlan'>,
): void {
  const body = { ...problem(slug, detail, errors), ...extra };
  res.status(body.status).type('application/problem+json').set('Cache-Control', 'no-store');
  if (body.status === 401) res.set('WWW-Authenticate', 'Bearer');
  res.json(body);
}
