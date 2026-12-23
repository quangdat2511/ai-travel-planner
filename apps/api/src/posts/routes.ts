import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { authenticate, type Session, type SessionStore } from '../auth/sessions.js';
import {
  characters,
  jsonBodyLater,
  objectBody,
  readObjectBody,
  sendInvalidBody,
  sendNotAnObject,
  unknownFields,
} from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { noStore, notAllowed, pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import { ID_PATTERN } from '../places/catalog.js';
import { type PlaceRecord, placeStatus } from '../places/place.js';
import type { PlaceRepository } from '../places/repository.js';
import {
  POST_KINDS,
  POST_STATUSES,
  type ListPostsFilter,
  type PostCommentRecord,
  type PostKind,
  type PostRecord,
  type PostRepository,
  type PostStatus,
} from './repository.js';

const MAX_POST_CONTENT = 2000;
const MAX_COMMENT_CONTENT = 1000;
const MAX_PHOTO_URL = 500;
const MAX_REJECTION_REASON = 500;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;

export interface PostRouteDeps {
  posts: PostRepository;
  places: PlaceRepository;
  sessions: SessionStore;
  now: () => Date;
  newId?: () => string;
}

export function postsRouter(deps: PostRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);

  router
    .route('/')
    .get((req, res) => listPosts(deps, req, res))
    .post(jsonBodyLater, (req, res) => createPost(deps, req, res))
    .all(notAllowed('GET, POST'));

  router
    .route('/:postId')
    .get((req, res) => getPost(deps, req, res))
    .delete((req, res) => deletePost(deps, req, res))
    .all(notAllowed('GET, DELETE'));

  router
    .route('/:postId/approve')
    .post((req, res) => approvePost(deps, req, res))
    .all(notAllowed('POST'));

  router
    .route('/:postId/reject')
    .post(jsonBodyLater, (req, res) => rejectPost(deps, req, res))
    .all(notAllowed('POST'));

  router
    .route('/:postId/like')
    .put((req, res) => likePost(deps, req, res))
    .delete((req, res) => unlikePost(deps, req, res))
    .all(notAllowed('PUT, DELETE'));

  router
    .route('/:postId/comments')
    .get((req, res) => listComments(deps, req, res))
    .post(jsonBodyLater, (req, res) => createComment(deps, req, res))
    .all(notAllowed('GET, POST'));

  return router;
}

async function optionalCaller(
  req: Request,
  res: Response,
  deps: PostRouteDeps,
): Promise<Session | null | 'handled'> {
  const result = await authenticate(
    req.get('Authorization'),
    deps.sessions,
    deps.now().getTime(),
    req.get('Cookie'),
  );
  if (result === 'invalid') {
    sendProblem(res, 'unauthenticated', 'The session token is not valid, or it has expired.');
    return 'handled';
  }
  return result === null ? null : result.session;
}

function queryParams(req: Request): URLSearchParams {
  return new URL(req.originalUrl, 'http://localhost').searchParams;
}

function isPostVisible(post: PostRecord, caller: Session | null): boolean {
  if (post.status === 'approved') return true;
  if (caller === null) return false;
  return caller.role === 'admin' || caller.userId === post.authorId;
}

async function placeNameMap(places: PlaceRepository): Promise<Map<string, string>> {
  const all = await places.list();
  return new Map(all.map((place) => [place.id, place.name]));
}

function postView(post: PostRecord, placeNames: ReadonlyMap<string, string>) {
  return {
    id: post.id,
    kind: post.kind,
    status: post.status,
    authorId: post.authorId,
    authorDisplayName: post.authorDisplayName,
    authorRole: post.authorRole,
    content: post.content,
    placeId: post.placeId,
    placeName: post.placeId === null ? null : (placeNames.get(post.placeId) ?? null),
    photoUrl: post.photoUrl,
    likeCount: post.likeCount,
    commentCount: post.commentCount,
    likedByMe: post.likedByMe,
    reviewedAt: post.reviewedAt === null ? null : cityInstant(post.reviewedAt),
    rejectionReason: post.rejectionReason,
    createdAt: cityInstant(post.createdAt),
  };
}

function commentView(comment: PostCommentRecord) {
  return {
    id: comment.id,
    postId: comment.postId,
    authorId: comment.authorId,
    authorDisplayName: comment.authorDisplayName,
    authorRole: comment.authorRole,
    content: comment.content,
    createdAt: cityInstant(comment.createdAt),
  };
}

async function listPosts(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await optionalCaller(req, res, deps);
  if (caller === 'handled') return;

  const params = queryParams(req);
  const errors: ParameterError[] = [];
  const allowed = new Set(['kind', 'placeId', 'status', 'mine', 'limit']);
  for (const key of params.keys()) {
    if (!allowed.has(key)) {
      errors.push({ parameter: key, detail: 'This query parameter is not supported.' });
    }
  }

  let kind: PostKind | undefined;
  const rawKind = params.get('kind');
  if (rawKind !== null) {
    if ((POST_KINDS as readonly string[]).includes(rawKind)) {
      kind = rawKind as PostKind;
    } else {
      errors.push({ parameter: 'kind', detail: 'Use moment or ad.' });
    }
  }

  let placeId: string | undefined;
  const rawPlaceId = params.get('placeId');
  if (rawPlaceId !== null) {
    if (ID_PATTERN.test(rawPlaceId)) {
      placeId = rawPlaceId;
    } else {
      errors.push({ parameter: 'placeId', detail: 'placeId is not a valid id.' });
    }
  }

  let mine = false;
  const rawMine = params.get('mine');
  if (rawMine !== null) {
    if (rawMine === 'true') mine = true;
    else if (rawMine === 'false') mine = false;
    else errors.push({ parameter: 'mine', detail: 'Use true or false.' });
  }

  let requestedStatus: PostStatus | undefined;
  const rawStatus = params.get('status');
  if (rawStatus !== null) {
    if ((POST_STATUSES as readonly string[]).includes(rawStatus)) {
      requestedStatus = rawStatus as PostStatus;
    } else {
      errors.push({ parameter: 'status', detail: 'Use pending, approved, or rejected.' });
    }
  }

  let limit = DEFAULT_LIMIT;
  const rawLimit = params.get('limit');
  if (rawLimit !== null) {
    const parsed = /^\d{1,3}$/.test(rawLimit) ? Number(rawLimit) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      errors.push({
        parameter: 'limit',
        detail: `Use a whole number from 1 to ${String(MAX_LIMIT)}.`,
      });
    } else {
      limit = parsed;
    }
  }

  if (errors.length > 0) {
    sendProblem(res, 'validation', 'One or more query parameters are invalid.', errors);
    return;
  }

  if (mine) {
    if (caller === null) {
      sendProblem(res, 'unauthenticated', 'Sign in to view your own posts.');
      return;
    }
  } else if (requestedStatus !== undefined && requestedStatus !== 'approved') {
    if (caller === null) {
      sendProblem(res, 'unauthenticated', 'Sign in as an admin to list unapproved posts.');
      return;
    }
    if (caller.role !== 'admin') {
      sendProblem(res, 'forbidden', 'Only an admin can list pending or rejected posts.');
      return;
    }
  }

  const filter: ListPostsFilter = {
    limit,
    ...(kind === undefined ? {} : { kind }),
    ...(placeId === undefined ? {} : { placeId }),
    ...(mine && caller !== null ? { authorId: caller.userId } : {}),
    ...(mine
      ? requestedStatus === undefined
        ? {}
        : { status: requestedStatus }
      : { status: requestedStatus ?? 'approved' }),
  };

  const [items, placeNames] = await Promise.all([
    deps.posts.list(filter, caller?.userId ?? null),
    placeNameMap(deps.places),
  ]);

  res.json({ items: items.map((item) => postView(item, placeNames)) });
}

async function createPost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['kind', 'content', 'placeId', 'photoUrl'], errors);

  const kind = readKind(body, errors);
  const content = readContent(body, 'content', MAX_POST_CONTENT, errors);
  const placeId = readPlaceId(body, errors);
  const photoUrl = readPhotoUrl(body, errors);

  if (
    errors.length > 0 ||
    kind === null ||
    content === null ||
    placeId === undefined ||
    photoUrl === undefined
  ) {
    sendInvalidBody(res, errors);
    return;
  }

  if (kind === 'ad' && caller.session.role !== 'business') {
    sendProblem(res, 'forbidden', 'Only a business account can submit an advertisement post.');
    return;
  }

  let resolvedPlace: PlaceRecord | null = null;
  if (placeId !== null) {
    const allPlaces = await deps.places.list();
    const found = allPlaces.find((p) => p.id === placeId);
    if (found === undefined) {
      sendProblem(res, 'not-found', 'There is no place with this id.');
      return;
    }
    if (placeStatus(found) === 'incomplete' && caller.session.role !== 'admin') {
      sendProblem(res, 'forbidden', 'Only an admin can link an incomplete place.');
      return;
    }
    resolvedPlace = found;
  }

  const created = await deps.posts.create({
    id: (deps.newId ?? (() => `post-${randomUUID()}`))(),
    authorId: caller.session.userId,
    authorRole: caller.session.role,
    kind,
    status: kind === 'ad' ? 'pending' : 'approved',
    content,
    placeId: resolvedPlace?.id ?? null,
    photoUrl,
    createdAt: deps.now(),
  });

  const placeNames =
    resolvedPlace === null
      ? new Map<string, string>()
      : new Map([[resolvedPlace.id, resolvedPlace.name]]);

  res.status(201).json(postView(created, placeNames));
}

async function getPost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await optionalCaller(req, res, deps);
  if (caller === 'handled') return;

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller?.userId ?? null);
  if (post === null || !isPostVisible(post, caller)) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }

  const placeNames = await placeNameMap(deps.places);
  res.json(postView(post, placeNames));
}

async function deletePost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller.session.userId);
  if (post === null) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }
  if (post.authorId !== caller.session.userId && caller.session.role !== 'admin') {
    sendProblem(res, 'forbidden', 'Only the author or an admin can delete this post.');
    return;
  }

  await deps.posts.delete(postId);
  res.sendStatus(204);
}

async function approvePost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  if (caller.session.role !== 'admin') {
    sendProblem(res, 'forbidden', 'Only an admin can approve an advertisement.');
    return;
  }

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller.session.userId);
  if (post === null) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }
  if (post.kind !== 'ad') {
    sendProblem(res, 'invalid-post-state', 'Only business advertisement posts require approval.');
    return;
  }

  const updated = await deps.posts.moderate(
    postId,
    {
      status: 'approved',
      reviewedBy: caller.session.userId,
      reviewedAt: deps.now(),
      rejectionReason: null,
    },
    caller.session.userId,
  );
  if (updated === null) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }
  const placeNames = await placeNameMap(deps.places);
  res.json(postView(updated, placeNames));
}

async function rejectPost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  if (caller.session.role !== 'admin') {
    sendProblem(res, 'forbidden', 'Only an admin can reject an advertisement.');
    return;
  }

  let reason: string | null = null;
  const keptError: unknown = res.locals.bodyError;
  if (typeof keptError === 'string') {
    sendNotAnObject(res, keptError);
    return;
  }
  if (req.body !== undefined) {
    const body = objectBody(req.body);
    if (body === null) {
      sendNotAnObject(res);
      return;
    }
    const errors: ParameterError[] = [];
    unknownFields(body, ['reason'], errors);
    const parsedReason = readOptionalReason(body, errors);
    if (errors.length > 0 || parsedReason === undefined) {
      sendInvalidBody(res, errors);
      return;
    }
    reason = parsedReason;
  }

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller.session.userId);
  if (post === null) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }
  if (post.kind !== 'ad') {
    sendProblem(res, 'invalid-post-state', 'Only business advertisement posts can be rejected.');
    return;
  }

  const updated = await deps.posts.moderate(
    postId,
    {
      status: 'rejected',
      reviewedBy: caller.session.userId,
      reviewedAt: deps.now(),
      rejectionReason: reason,
    },
    caller.session.userId,
  );
  if (updated === null) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }
  const placeNames = await placeNameMap(deps.places);
  res.json(postView(updated, placeNames));
}

async function likePost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller.session.userId);
  if (post?.status !== 'approved') {
    sendProblem(res, 'not-found', 'There is no approved post with this id.');
    return;
  }

  const likeCount = await deps.posts.like(postId, caller.session.userId, deps.now());
  res.json({ postId, likedByMe: true, likeCount });
}

async function unlikePost(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller.session.userId);
  if (post?.status !== 'approved') {
    sendProblem(res, 'not-found', 'There is no approved post with this id.');
    return;
  }

  const likeCount = await deps.posts.unlike(postId, caller.session.userId);
  res.json({ postId, likedByMe: false, likeCount });
}

async function listComments(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await optionalCaller(req, res, deps);
  if (caller === 'handled') return;

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller?.userId ?? null);
  if (post === null || !isPostVisible(post, caller)) {
    sendProblem(res, 'not-found', 'There is no post with this id.');
    return;
  }

  const items = await deps.posts.listComments(postId);
  res.json({ items: items.map(commentView) });
}

async function createComment(deps: PostRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const postId = pathParam(req, 'postId');
  const post = await deps.posts.findById(postId, caller.session.userId);
  if (post?.status !== 'approved') {
    sendProblem(res, 'not-found', 'There is no approved post with this id.');
    return;
  }

  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['content'], errors);
  const content = readContent(body, 'content', MAX_COMMENT_CONTENT, errors);

  if (errors.length > 0 || content === null) {
    sendInvalidBody(res, errors);
    return;
  }

  const created = await deps.posts.createComment({
    id: (deps.newId ?? (() => `cmt-${randomUUID()}`))(),
    postId,
    authorId: caller.session.userId,
    authorRole: caller.session.role,
    content,
    createdAt: deps.now(),
  });

  res.status(201).json(commentView(created));
}

function readKind(body: Record<string, unknown>, errors: ParameterError[]): PostKind | null {
  const raw = body.kind;
  if (raw === undefined) return 'moment';
  if (typeof raw === 'string' && (POST_KINDS as readonly string[]).includes(raw)) {
    return raw as PostKind;
  }
  errors.push({ parameter: 'kind', detail: 'Use moment or ad.' });
  return null;
}

function readContent(
  body: Record<string, unknown>,
  name: string,
  maxLength: number,
  errors: ParameterError[],
): string | null {
  const raw = body[name];
  if (typeof raw !== 'string') {
    errors.push({
      parameter: name,
      detail: raw === undefined ? 'This field is required.' : 'This field must be a string.',
    });
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    errors.push({ parameter: name, detail: 'This field cannot be empty.' });
    return null;
  }
  if (characters(trimmed) > maxLength) {
    errors.push({
      parameter: name,
      detail: `Use at most ${String(maxLength)} characters.`,
    });
    return null;
  }
  return trimmed;
}

function readPlaceId(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  const raw = body.placeId;
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    errors.push({ parameter: 'placeId', detail: 'placeId must be a string or null.' });
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!ID_PATTERN.test(trimmed)) {
    errors.push({ parameter: 'placeId', detail: 'placeId is not a valid id.' });
    return undefined;
  }
  return trimmed;
}

function readPhotoUrl(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  const raw = body.photoUrl;
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    errors.push({ parameter: 'photoUrl', detail: 'photoUrl must be a string or null.' });
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (characters(trimmed) > MAX_PHOTO_URL) {
    errors.push({
      parameter: 'photoUrl',
      detail: `photoUrl may have at most ${String(MAX_PHOTO_URL)} characters.`,
    });
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      errors.push({ parameter: 'photoUrl', detail: 'photoUrl must use https.' });
      return undefined;
    }
  } catch {
    errors.push({ parameter: 'photoUrl', detail: 'photoUrl must be a valid https URL.' });
    return undefined;
  }
  return trimmed;
}

function readOptionalReason(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  const raw = body.reason;
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    errors.push({ parameter: 'reason', detail: 'reason must be a string or null.' });
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (characters(trimmed) > MAX_REJECTION_REASON) {
    errors.push({
      parameter: 'reason',
      detail: `reason may have at most ${String(MAX_REJECTION_REASON)} characters.`,
    });
    return undefined;
  }
  return trimmed;
}
