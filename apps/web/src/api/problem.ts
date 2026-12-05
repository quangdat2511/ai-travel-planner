export const PROBLEM_TYPE_BASE = 'https://ai-travel-planner.example/problems/';

export const PROBLEM_TYPES = {
  validation: `${PROBLEM_TYPE_BASE}validation`,
  invalidCursor: `${PROBLEM_TYPE_BASE}invalid-cursor`,
  unauthenticated: `${PROBLEM_TYPE_BASE}unauthenticated`,
  forbidden: `${PROBLEM_TYPE_BASE}forbidden`,
  groupNotFound: `${PROBLEM_TYPE_BASE}group-not-found`,
  notFound: `${PROBLEM_TYPE_BASE}not-found`,
  methodNotAllowed: `${PROBLEM_TYPE_BASE}method-not-allowed`,
  internal: `${PROBLEM_TYPE_BASE}internal`,
} as const;

export type KnownProblemKind = keyof typeof PROBLEM_TYPES;
export type ProblemKind = KnownProblemKind | 'unknown';

export interface ParameterError {
  parameter: string;
  detail: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  errors?: ParameterError[];
}

const KIND_BY_TYPE = new Map<string, KnownProblemKind>(
  (Object.entries(PROBLEM_TYPES) as [KnownProblemKind, string][]).map(([kind, uri]) => [uri, kind]),
);

/** Classifies a RFC 9457 problem solely by its `type` URI, never by `title` or `detail`. */
export function classifyProblemType(typeUri: string): ProblemKind {
  return KIND_BY_TYPE.get(typeUri) ?? 'unknown';
}

function isParameterError(value: unknown): value is ParameterError {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.parameter === 'string' && typeof record.detail === 'string';
}

export function isProblemDetails(value: unknown): value is ProblemDetails {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.type !== 'string' ||
    typeof record.title !== 'string' ||
    typeof record.status !== 'number' ||
    !Number.isInteger(record.status) ||
    typeof record.detail !== 'string'
  ) {
    return false;
  }
  if (record.errors !== undefined) {
    if (!Array.isArray(record.errors) || !record.errors.every(isParameterError)) {
      return false;
    }
  }
  return true;
}

export class ApiProblemError extends Error {
  readonly problem: ProblemDetails;
  readonly kind: ProblemKind;
  readonly status: number;

  constructor(problem: ProblemDetails) {
    super(problem.detail);
    this.name = 'ApiProblemError';
    this.problem = problem;
    this.kind = classifyProblemType(problem.type);
    this.status = problem.status;
  }

  getFieldErrors(): Record<string, string[]> {
    const grouped: Record<string, string[]> = {};
    for (const entry of this.problem.errors ?? []) {
      const existing = grouped[entry.parameter];
      if (existing === undefined) {
        grouped[entry.parameter] = [entry.detail];
      } else {
        existing.push(entry.detail);
      }
    }
    return grouped;
  }
}

export class ApiTransportError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiTransportError';
    this.status = status;
  }
}
