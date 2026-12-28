// Request helpers and response assertions for docs/contract/plans.md.
import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';

const INSTANT = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/);

function expectNoStore(res: Response): void {
  expect(res.headers['cache-control']).toBe('no-store');
}

export const tripShape = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,64}$/),
    groupId: z.string().regex(/^[a-z0-9-]{1,64}$/),
    title: z.string().min(1).max(100),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    createdBy: z.string().regex(/^[a-z0-9-]{1,64}$/),
    createdAt: INSTANT,
  })
  .strict();

export type TripView = z.infer<typeof tripShape>;

const proposedPlaceShape = z
  .object({
    placeId: z.string().regex(/^[a-z0-9-]{1,64}$/),
    reason: z.string().min(1),
    score: z.number().min(0).max(10).optional(),
  })
  .strict();

const costBreakdownShape = z
  .object({
    perMember: z.array(z.object({ memberId: z.string(), totalVnd: z.int().min(0) }).strict()),
    totalVnd: z.int().min(0),
    stops: z.array(
      z
        .object({
          dayIndex: z.int().min(0),
          stopIndex: z.int().min(0),
          date: z.iso.date(),
          placeId: z.string(),
          perMember: z.array(z.object({ memberId: z.string(), totalVnd: z.int().min(0) }).strict()),
          totalVnd: z.int().min(0),
        })
        .strict(),
    ),
  })
  .strict();

export const planShape = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,64}$/),
    tripId: z.string().regex(/^[a-z0-9-]{1,64}$/),
    groupId: z.string().regex(/^[a-z0-9-]{1,64}$/),
    createdBy: z.string().regex(/^[a-z0-9-]{1,64}$/),
    status: z.enum(['proposed', 'draft', 'saved']),
    mode: z.enum(['agent', 'manual']),
    revision: z.int().min(1),
    updatedBy: z.string().regex(/^[a-z0-9-]{1,64}$/),
    prompt: z.string().nullable(),
    proposedPlaces: z.array(proposedPlaceShape).max(12),
    dayFrame: z.string().nullable(),
    pinnedPlaceIds: z.array(z.string()),
    removedPlaceIds: z.array(z.string()),
    schedule: z
      .object({
        days: z.array(
          z
            .object({
              date: z.iso.date(),
              stops: z.array(
                z
                  .object({
                    placeId: z.string(),
                    arrive: z.string(),
                    leave: z.string(),
                    items: z.array(z.object({ memberId: z.string(), itemId: z.string() }).strict()),
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
      })
      .strict()
      .nullable(),
    cost: costBreakdownShape.nullable(),
    warnings: z.array(z.string()),
    createdAt: INSTANT,
    updatedAt: INSTANT,
    savedAt: INSTANT.nullable(),
  })
  .strict()
  // docs/contract/plans.md, Plan: 8 to 12 proposed places in agent mode, none in manual mode.
  .refine(
    (plan) =>
      plan.mode === 'manual' ? plan.proposedPlaces.length === 0 : plan.proposedPlaces.length >= 8,
    { path: ['proposedPlaces'], message: 'agent mode has 8 to 12 places, manual mode has none' },
  );

export type PlanView = z.infer<typeof planShape>;

function withAuth(req: request.Test, token?: string): request.Test {
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}

export function createTrip(
  app: Express,
  token: string | undefined,
  groupId: string,
  body: unknown,
): request.Test {
  return withAuth(request(app).post(`/v1/groups/${groupId}/trips`), token).send(
    body as Record<string, unknown>,
  );
}

export function listTrips(app: Express, token: string | undefined, groupId: string): request.Test {
  return withAuth(request(app).get(`/v1/groups/${groupId}/trips`), token);
}

export function getTrip(app: Express, token: string | undefined, tripId: string): request.Test {
  return withAuth(request(app).get(`/v1/trips/${tripId}`), token);
}

export function startPlan(
  app: Express,
  token: string | undefined,
  tripId: string,
  body: unknown = {},
  idempotencyKey?: string,
): request.Test {
  const req = withAuth(request(app).post(`/v1/trips/${tripId}/plans`), token);
  if (idempotencyKey !== undefined) {
    req.set('Idempotency-Key', idempotencyKey);
  }
  return req.send(body as Record<string, unknown>);
}

export function listPlans(app: Express, token: string | undefined, tripId: string): request.Test {
  return withAuth(request(app).get(`/v1/trips/${tripId}/plans`), token);
}

export function getPlan(app: Express, token: string | undefined, planId: string): request.Test {
  return withAuth(request(app).get(`/v1/plans/${planId}`), token);
}

export function confirmPlaces(
  app: Express,
  token: string | undefined,
  planId: string,
  body: unknown,
): request.Test {
  return withAuth(request(app).post(`/v1/plans/${planId}/confirm-places`), token).send(
    body as Record<string, unknown>,
  );
}

export function editPlan(
  app: Express,
  token: string | undefined,
  planId: string,
  body: unknown,
): request.Test {
  return withAuth(request(app).put(`/v1/plans/${planId}`), token).send(
    body as Record<string, unknown>,
  );
}

export function savePlan(
  app: Express,
  token: string | undefined,
  planId: string,
  body?: unknown,
): request.Test {
  const req = withAuth(request(app).post(`/v1/plans/${planId}/save`), token);
  return body === undefined ? req : req.send(body as Record<string, unknown>);
}

export function expectTrip(res: Response, status = 200): TripView {
  expect(res.status).toBe(status);
  expectNoStore(res);
  return tripShape.parse(res.body);
}

export function expectPlan(res: Response, status = 200): PlanView {
  expect(res.status).toBe(status);
  expectNoStore(res);
  return planShape.parse(res.body);
}

export function expectPlanList(res: Response): PlanView[] {
  expect(res.status).toBe(200);
  expectNoStore(res);
  const parsed = z
    .object({ items: z.array(planShape) })
    .strict()
    .parse(res.body);
  return parsed.items;
}
