import express, { type Request, type Response, type Router } from 'express';
import type { Session, SessionStore } from '../auth/sessions.js';
import { sendProblem } from '../http/problem.js';
import { noStore, notAllowed, pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import { ID_PATTERN } from '../places/catalog.js';
import { type PlaceRecord, placeStatus } from '../places/place.js';
import type { PlaceRepository } from '../places/repository.js';
import { toPlaceViews } from '../places/routes.js';
import type { UserPlaceRepository } from './user-places.js';

export interface UserPlacesRouteDeps {
  places: PlaceRepository;
  userPlaces: UserPlaceRepository;
  sessions: SessionStore;
  now: () => Date;
}

/** Mounted at /v1/me (docs/contract/user-places.md). */
export function userPlacesRouter(deps: UserPlacesRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router
    .route('/places')
    .get((req, res) => listMyPlaces(deps, req, res))
    .all(notAllowed('GET, HEAD'));
  router
    .route('/want-to-go/:placeId')
    .put((req, res) => putWantToGo(deps, req, res))
    .delete((req, res) => deleteWantToGo(deps, req, res))
    .all(notAllowed('PUT, DELETE'));
  router
    .route('/check-ins/:placeId')
    .put((req, res) => putCheckIn(deps, req, res))
    .all(notAllowed('PUT'));
  return router;
}

async function resolveAccessiblePlace(
  placesRepo: PlaceRepository,
  placeId: string,
  caller: Session,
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
  if (placeStatus(place) === 'incomplete' && caller.role !== 'admin') {
    sendProblem(res, 'forbidden', 'Only an admin can access an incomplete place.');
    return null;
  }
  return place;
}

async function listMyPlaces(deps: UserPlacesRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const [wantEntries, visitedEntries, allPlaces] = await Promise.all([
    deps.userPlaces.listPlaces(caller.session.userId, 'want_to_go'),
    deps.userPlaces.listPlaces(caller.session.userId, 'visited'),
    deps.places.list(),
  ]);

  const byId = new Map(allPlaces.map((place) => [place.id, place]));
  const visibleFilter = (place: PlaceRecord | undefined): place is PlaceRecord =>
    place !== undefined && (placeStatus(place) !== 'incomplete' || caller.session.role === 'admin');

  const wantRecords = wantEntries.map((entry) => byId.get(entry.placeId)).filter(visibleFilter);
  const visitedRecords = visitedEntries
    .map((entry) => byId.get(entry.placeId))
    .filter(visibleFilter);

  const uniqueRecords = [
    ...new Map([...wantRecords, ...visitedRecords].map((p) => [p.id, p])).values(),
  ];
  const views = await toPlaceViews(uniqueRecords, caller.session, null, deps.userPlaces);
  const viewById = new Map(views.map((view) => [view.id, view]));

  const wantToGo = wantEntries.flatMap((entry) => {
    const place = viewById.get(entry.placeId);
    return place === undefined ? [] : [{ place, addedAt: cityInstant(entry.createdAt) }];
  });
  const visited = visitedEntries.flatMap((entry) => {
    const place = viewById.get(entry.placeId);
    return place === undefined ? [] : [{ place, visitedAt: cityInstant(entry.createdAt) }];
  });

  res.json({ wantToGo, visited });
}

async function putWantToGo(deps: UserPlacesRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const place = await resolveAccessiblePlace(
    deps.places,
    pathParam(req, 'placeId'),
    caller.session,
    res,
  );
  if (place === null) return;

  const entry = await deps.userPlaces.addWantToGoPlace(caller.session.userId, place.id, deps.now());
  const visited = await deps.userPlaces.hasVisited(caller.session.userId, place.id);
  res.json({
    placeId: place.id,
    wantToGo: true,
    visited,
    addedAt: cityInstant(entry.createdAt),
  });
}

async function deleteWantToGo(
  deps: UserPlacesRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const place = await resolveAccessiblePlace(
    deps.places,
    pathParam(req, 'placeId'),
    caller.session,
    res,
  );
  if (place === null) return;

  await deps.userPlaces.removeWantToGoPlace(caller.session.userId, place.id);
  const visited = await deps.userPlaces.hasVisited(caller.session.userId, place.id);
  res.json({
    placeId: place.id,
    wantToGo: false,
    visited,
  });
}

async function putCheckIn(deps: UserPlacesRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const place = await resolveAccessiblePlace(
    deps.places,
    pathParam(req, 'placeId'),
    caller.session,
    res,
  );
  if (place === null) return;

  const entry = await deps.userPlaces.checkInPlace(caller.session.userId, place.id, deps.now());
  const wantToGoIds = await deps.userPlaces.wantToGoPlaceIds(caller.session.userId);
  res.json({
    placeId: place.id,
    wantToGo: wantToGoIds.has(place.id),
    visited: true,
    visitedAt: cityInstant(entry.createdAt),
  });
}
