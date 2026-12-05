import type { ErrorRequestHandler, Response } from 'express';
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

/** Turns the errors of express.json into 400 validation problems. */
export const onBodyError: ErrorRequestHandler = (error, _req, res, next) => {
  const type = (error as { type?: unknown } | null)?.type;
  if (type === 'entity.too.large') {
    sendNotAnObject(res, 'The body is larger than 10 KB.');
  } else if (typeof type === 'string' && type.startsWith('entity.')) {
    sendNotAnObject(res, 'The body is not valid JSON.');
  } else if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
    sendNotAnObject(res);
  } else {
    next(error);
  }
};
