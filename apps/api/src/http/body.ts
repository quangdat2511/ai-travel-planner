import type { ErrorRequestHandler, Request, Response, Router } from 'express';
import express from 'express';
import { type ParameterError, sendProblem } from './problem.js';

// JSON request bodies (docs/contract/auth.md, section 1): a JSON object of 10 KB at most, with
// only the fields of the contract. Each wrong field is one item of `errors`.

export const jsonBody = express.json({ limit: '10kb' });

const NOT_AN_OBJECT = 'Send a JSON object with Content-Type: application/json.';

/** The body as a plain object, or null for anything else (an array, a string, no body). */
export function objectBody(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Adds an error for each field that the contract does not name. */
export function unknownFields(
  body: Record<string, unknown>,
  allowed: readonly string[],
  errors: ParameterError[],
): void {
  for (const name of Object.keys(body)) {
    if (!allowed.includes(name)) {
      errors.push({ parameter: name, detail: 'This field is not part of the request.' });
    }
  }
}

/** The value as a string, or null with an error when it is missing or is not a string. */
export function requiredString(
  body: Record<string, unknown>,
  name: string,
  errors: ParameterError[],
): string | null {
  const value = body[name];
  if (typeof value === 'string') return value;
  errors.push({
    parameter: name,
    detail: value === undefined ? 'This field is required.' : 'This field must be a string.',
  });
  return null;
}

/** The length in characters (code points), so that "ễ" or an emoji counts as one. */
export function characters(text: string): number {
  return Array.from(text).length;
}

export function sendInvalidBody(res: Response, errors: ParameterError[]): void {
  const count = errors.length;
  const detail = `${count} field${count === 1 ? ' is' : 's are'} invalid.`;
  sendProblem(res, 'validation', detail, errors);
}

export function sendNotAnObject(res: Response, detail = NOT_AN_OBJECT): void {
  sendProblem(res, 'validation', 'The body is not a JSON object.', [{ parameter: 'body', detail }]);
}

/** The detail for an error of express.json, or null when the error is not about the body. */
function bodyErrorDetail(error: unknown): string | null {
  const type = (error as { type?: unknown } | null)?.type;
  if (type === 'entity.too.large') return 'The body is larger than 10 KB.';
  if (typeof type === 'string' && type.startsWith('entity.')) return 'The body is not valid JSON.';
  if (type === 'encoding.unsupported' || type === 'charset.unsupported') return NOT_AN_OBJECT;
  return null;
}

/** Turns the errors of express.json into 400 validation problems at once. */
export const onBodyError: ErrorRequestHandler = (error, _req, res, next) => {
  const detail = bodyErrorDetail(error);
  if (detail === null) next(error);
  else sendNotAnObject(res, detail);
};

/**
 * Parses a JSON body, but keeps a body error for later. A route whose contract checks the session
 * and the path before the body (put-spending-cap.md, section 3) uses this, then readObjectBody.
 */
export const jsonBodyLater: Router = express.Router();
jsonBodyLater.use(jsonBody, ((error, _req, res, next) => {
  const detail = bodyErrorDetail(error);
  if (detail === null) {
    next(error);
    return;
  }
  res.locals.bodyError = detail;
  next();
}) satisfies ErrorRequestHandler);

/** The body as a plain object, or null after a 400 response. */
export function readObjectBody(req: Request, res: Response): Record<string, unknown> | null {
  const kept: unknown = res.locals.bodyError;
  if (typeof kept === 'string') {
    sendNotAnObject(res, kept);
    return null;
  }
  const body = objectBody(req.body);
  if (body === null) sendNotAnObject(res);
  return body;
}

export const MAX_VND = 1_000_000_000;

/**
 * An amount of money: a whole number of dong from 0 to 1000000000, or null (groups.md,
 * section 1). Returns undefined, with an error, for any other value.
 */
export function readMoney(
  body: Record<string, unknown>,
  name: string,
  errors: ParameterError[],
): number | null | undefined {
  const value = body[name];
  if (value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_VND) {
    return value;
  }
  errors.push({
    parameter: name,
    detail:
      value === undefined
        ? 'This field is required.'
        : 'Use a whole number of dong from 0 to 1000000000, or null.',
  });
  return undefined;
}
