import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { authenticate, type Session, type SessionStore } from '../auth/sessions.js';
import { characters, readObjectBody, sendInvalidBody, unknownFields } from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import type { UserPlaceRepository } from '../users/user-places.js';
import { ID_PATTERN } from './catalog.js';
import { type PlaceRecord, placeStatus } from './place.js';
import type { PlaceRepository } from './repository.js';
import type { PlaceReview, PlaceReviewRepository } from './reviews.js';

const MAX_COMMENT_LENGTH = 1000;

export interface ReviewRouteDeps {
  places: PlaceRepository;
  userPlaces: UserPlaceRepository;
  reviews: PlaceReviewRepository;
  sessions: SessionStore;
  now: () => Date;
  newId?: () => string;
}

async function resolvePlaceForReview(
  placesRepo: PlaceRepository,
  placeId: string,
  caller: Session | null,
  res: Response,
): Promise<PlaceRecord | null> {
  if (!ID_PATTERN.test(placeId)) {
    sendProblem(res, 'not-found', 'There is no place with this id.');
    return null;
  }
  const all = await placesRepo.list();
  const place = all.find((item) => item.id === placeId);
  if (place === undefined) {
    sendProblem(res, 'not-found', 'There is no place with this id.');
    return null;
  }
  if (placeStatus(place) === 'incomplete' && caller?.role !== 'admin') {
    sendProblem(res, 'forbidden', 'Only an admin can view an incomplete place.');
    return null;
  }
  return place;
}

export async function buildReviewsSummary(reviewsRepo: PlaceReviewRepository, placeId: string) {
  const items = await reviewsRepo.listByPlace(placeId);
  const reviewCount = items.length;
  const averageRating =
    reviewCount === 0
      ? null
      : Math.round((items.reduce((sum, r) => sum + r.rating, 0) / reviewCount) * 100) / 100;
  return {
    items: items.map(reviewView),
    averageRating,
    reviewCount,
  };
}

export async function listPlaceReviews(
  deps: ReviewRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const result = await authenticate(
    req.get('Authorization'),
    deps.sessions,
    deps.now().getTime(),
    req.get('Cookie'),
  );
  const caller = result === null || result === 'invalid' ? result : result.session;
  if (caller === 'invalid') {
    sendProblem(res, 'unauthenticated', 'The session token is not valid, or it has expired.');
    return;
  }

  const place = await resolvePlaceForReview(deps.places, pathParam(req, 'placeId'), caller, res);
  if (place === null) return;

  const summary = await buildReviewsSummary(deps.reviews, place.id);

  res.set('Cache-Control', 'no-store');
  res.json(summary);
}

export async function upsertPlaceReview(
  deps: ReviewRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const place = await resolvePlaceForReview(
    deps.places,
    pathParam(req, 'placeId'),
    caller.session,
    res,
  );
  if (place === null) return;

  const checkedIn = await deps.userPlaces.hasVisited(caller.session.userId, place.id);
  if (!checkedIn) {
    sendProblem(res, 'check-in-required', 'Check in at this place before reviewing it.');
    return;
  }

  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['rating', 'comment'], errors);
  const rating = readRating(body, errors);
  const comment = readComment(body, errors);

  if (errors.length > 0 || rating === null || comment === undefined) {
    sendInvalidBody(res, errors);
    return;
  }

  const { created, review } = await deps.reviews.upsert({
    id: (deps.newId ?? randomUUID)(),
    placeId: place.id,
    userId: caller.session.userId,
    rating,
    comment,
    now: deps.now(),
  });

  res.set('Cache-Control', 'no-store');
  res.status(created ? 201 : 200).json(reviewView(review));
}

function readRating(body: Record<string, unknown>, errors: ParameterError[]): number | null {
  const raw = body.rating;
  if (raw === undefined) {
    errors.push({ parameter: 'rating', detail: 'rating is required.' });
    return null;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 5) {
    errors.push({ parameter: 'rating', detail: 'rating must be an integer from 1 to 5.' });
    return null;
  }
  return raw;
}

function readComment(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  const raw = body.comment;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    errors.push({ parameter: 'comment', detail: 'comment must be a string or null.' });
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (characters(trimmed) > MAX_COMMENT_LENGTH) {
    errors.push({
      parameter: 'comment',
      detail: `comment may have at most ${String(MAX_COMMENT_LENGTH)} characters.`,
    });
    return undefined;
  }
  return trimmed;
}

function reviewView(review: PlaceReview) {
  return {
    id: review.id,
    placeId: review.placeId,
    authorId: review.authorId,
    authorDisplayName: review.authorDisplayName,
    rating: review.rating,
    comment: review.comment,
    createdAt: cityInstant(review.createdAt),
    updatedAt: cityInstant(review.updatedAt),
  };
}
