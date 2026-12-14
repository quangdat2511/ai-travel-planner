import type { Request, RequestHandler, Response } from 'express';
import { authenticate, type Caller, type SessionStore } from '../auth/sessions.js';
import { sendProblem } from './problem.js';

/** Every response of the account and group routes has Cache-Control: no-store. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/** 405 with the Allow header, for a method that the contract does not list. */
export function notAllowed(allow: string): RequestHandler {
  return (req, res) => {
    res.set('Allow', allow);
    sendProblem(res, 'method-not-allowed', `Use ${allow} on ${req.baseUrl}${req.path}.`);
  };
}

/** A path parameter. A wildcard parameter is an array, and it never matches an id. */
export function pathParam(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === 'string' ? value : '';
}

/**
 * The caller of a route that needs a session, or null after a 401 response. The user id of every
 * route comes from here, never from the request.
 */
export async function requireCaller(
  req: Request,
  res: Response,
  sessions: SessionStore,
  now: Date,
): Promise<Caller | null> {
  const caller = await authenticate(
    req.get('Authorization'),
    sessions,
    now.getTime(),
    req.get('Cookie'),
  );
  if (caller === null) {
    sendProblem(res, 'unauthenticated', 'Sign in, then send the token as a Bearer token.');
    return null;
  }
  if (caller === 'invalid') {
    sendProblem(res, 'unauthenticated', 'The session token is not valid, or it has expired.');
    return null;
  }
  return caller;
}
