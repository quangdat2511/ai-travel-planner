import type { AccountRepository } from '../auth/accounts.js';
import type { Role } from '../auth/sessions.js';
import type { SqlClient } from '../db/db.js';
import { compareCodePoints } from '../places/text.js';

export const POST_KINDS = ['moment', 'ad'] as const;
export type PostKind = (typeof POST_KINDS)[number];

export const POST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export interface PostRecord {
  id: string;
  kind: PostKind;
  status: PostStatus;
  authorId: string;
  authorDisplayName: string;
  authorRole: Role;
  content: string;
  placeId: string | null;
  photoUrl: string | null;
  likeCount: number;
  commentCount: number;
  likedByMe: boolean;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
}

export interface PostCommentRecord {
  id: string;
  postId: string;
  authorId: string;
  authorDisplayName: string;
  authorRole: Role;
  content: string;
  createdAt: Date;
}

export interface CreatePostInput {
  id: string;
  authorId: string;
  authorRole?: Role;
  kind: PostKind;
  status: PostStatus;
  content: string;
  placeId: string | null;
  photoUrl: string | null;
  createdAt: Date;
}

export interface ListPostsFilter {
  kind?: PostKind;
  status?: PostStatus;
  authorId?: string;
  placeId?: string;
  limit: number;
}

export interface ModeratePostInput {
  status: 'approved' | 'rejected';
  reviewedBy: string;
  reviewedAt: Date;
  rejectionReason: string | null;
}

export interface CreateCommentInput {
  id: string;
  postId: string;
  authorId: string;
  authorRole?: Role;
  content: string;
  createdAt: Date;
}

export interface PostRepository {
  create(input: CreatePostInput): Promise<PostRecord>;
  findById(id: string, viewerUserId: string | null): Promise<PostRecord | null>;
  list(filter: ListPostsFilter, viewerUserId: string | null): Promise<PostRecord[]>;
  delete(id: string): Promise<boolean>;
  moderate(
    id: string,
    input: ModeratePostInput,
    viewerUserId: string | null,
  ): Promise<PostRecord | null>;
  like(postId: string, userId: string, now: Date): Promise<number>;
  unlike(postId: string, userId: string): Promise<number>;
  listComments(postId: string): Promise<PostCommentRecord[]>;
  createComment(input: CreateCommentInput): Promise<PostCommentRecord>;
}

interface StoredPost {
  id: string;
  authorId: string;
  authorRole: Role;
  kind: PostKind;
  status: PostStatus;
  content: string;
  placeId: string | null;
  photoUrl: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
}

interface StoredComment {
  id: string;
  postId: string;
  authorId: string;
  authorRole: Role;
  content: string;
  createdAt: Date;
}

export class InMemoryPostRepository implements PostRepository {
  readonly #accounts: AccountRepository;
  readonly #posts = new Map<string, StoredPost>();
  readonly #likes = new Map<string, Set<string>>();
  readonly #comments = new Map<string, StoredComment[]>();

  constructor(accounts: AccountRepository) {
    this.#accounts = accounts;
  }

  async create(input: CreatePostInput): Promise<PostRecord> {
    const stored: StoredPost = {
      id: input.id,
      authorId: input.authorId,
      authorRole: input.authorRole ?? 'traveler',
      kind: input.kind,
      status: input.status,
      content: input.content,
      placeId: input.placeId,
      photoUrl: input.photoUrl,
      reviewedBy: null,
      reviewedAt: null,
      rejectionReason: null,
      createdAt: input.createdAt,
    };
    this.#posts.set(stored.id, stored);
    return this.#hydrate(stored, input.authorId);
  }

  async findById(id: string, viewerUserId: string | null): Promise<PostRecord | null> {
    const stored = this.#posts.get(id);
    if (stored === undefined) return null;
    return this.#hydrate(stored, viewerUserId);
  }

  async list(filter: ListPostsFilter, viewerUserId: string | null): Promise<PostRecord[]> {
    const matching = [...this.#posts.values()].filter((post) => {
      if (filter.kind !== undefined && post.kind !== filter.kind) return false;
      if (filter.status !== undefined && post.status !== filter.status) return false;
      if (filter.authorId !== undefined && post.authorId !== filter.authorId) return false;
      if (filter.placeId !== undefined && post.placeId !== filter.placeId) return false;
      return true;
    });
    matching.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compareCodePoints(a.id, b.id),
    );
    const sliced = matching.slice(0, filter.limit);
    return Promise.all(sliced.map((post) => this.#hydrate(post, viewerUserId)));
  }

  delete(id: string): Promise<boolean> {
    const existed = this.#posts.delete(id);
    this.#likes.delete(id);
    this.#comments.delete(id);
    return Promise.resolve(existed);
  }

  async moderate(
    id: string,
    input: ModeratePostInput,
    viewerUserId: string | null,
  ): Promise<PostRecord | null> {
    const stored = this.#posts.get(id);
    if (stored === undefined) return null;
    const updated: StoredPost = {
      ...stored,
      status: input.status,
      reviewedBy: input.reviewedBy,
      reviewedAt: input.reviewedAt,
      rejectionReason: input.rejectionReason,
    };
    this.#posts.set(id, updated);
    return this.#hydrate(updated, viewerUserId);
  }

  like(postId: string, userId: string, _now: Date): Promise<number> {
    let set = this.#likes.get(postId);
    if (set === undefined) {
      set = new Set<string>();
      this.#likes.set(postId, set);
    }
    set.add(userId);
    return Promise.resolve(set.size);
  }

  unlike(postId: string, userId: string): Promise<number> {
    const set = this.#likes.get(postId);
    set?.delete(userId);
    return Promise.resolve(set?.size ?? 0);
  }

  async listComments(postId: string): Promise<PostCommentRecord[]> {
    const list = [...(this.#comments.get(postId) ?? [])];
    list.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || compareCodePoints(a.id, b.id),
    );
    return Promise.all(
      list.map(async (comment) => {
        const account = await this.#accounts.findById(comment.authorId);
        return {
          id: comment.id,
          postId: comment.postId,
          authorId: comment.authorId,
          authorDisplayName: account?.displayName ?? 'Thành viên',
          authorRole: account?.role ?? comment.authorRole,
          content: comment.content,
          createdAt: comment.createdAt,
        };
      }),
    );
  }

  async createComment(input: CreateCommentInput): Promise<PostCommentRecord> {
    const list = this.#comments.get(input.postId) ?? [];
    const stored: StoredComment = {
      id: input.id,
      postId: input.postId,
      authorId: input.authorId,
      authorRole: input.authorRole ?? 'traveler',
      content: input.content,
      createdAt: input.createdAt,
    };
    list.push(stored);
    this.#comments.set(input.postId, list);
    const account = await this.#accounts.findById(input.authorId);
    return {
      id: stored.id,
      postId: stored.postId,
      authorId: stored.authorId,
      authorDisplayName: account?.displayName ?? 'Thành viên',
      authorRole: account?.role ?? stored.authorRole,
      content: stored.content,
      createdAt: stored.createdAt,
    };
  }

  async #hydrate(stored: StoredPost, viewerUserId: string | null): Promise<PostRecord> {
    const account = await this.#accounts.findById(stored.authorId);
    const likes = this.#likes.get(stored.id);
    const comments = this.#comments.get(stored.id);
    return {
      id: stored.id,
      kind: stored.kind,
      status: stored.status,
      authorId: stored.authorId,
      authorDisplayName: account?.displayName ?? 'Thành viên',
      authorRole: account?.role ?? stored.authorRole,
      content: stored.content,
      placeId: stored.placeId,
      photoUrl: stored.photoUrl,
      likeCount: likes?.size ?? 0,
      commentCount: comments?.length ?? 0,
      likedByMe: viewerUserId !== null && (likes?.has(viewerUserId) ?? false),
      reviewedBy: stored.reviewedBy,
      reviewedAt: stored.reviewedAt,
      rejectionReason: stored.rejectionReason,
      createdAt: stored.createdAt,
    };
  }
}

interface PostRow {
  id: string;
  author_id: string;
  display_name: string;
  role: Role;
  kind: PostKind;
  status: PostStatus;
  content: string;
  place_id: string | null;
  photo_url: string | null;
  like_count: string | number;
  comment_count: string | number;
  liked_by_me: boolean;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  rejection_reason: string | null;
  created_at: Date;
}

interface CommentRow {
  id: string;
  post_id: string;
  author_id: string;
  display_name: string;
  role: Role;
  content: string;
  created_at: Date;
}

const POST_SELECT = `
  SELECT
    p.id,
    p.author_id,
    u.display_name,
    u.role,
    p.kind,
    p.status,
    p.content,
    p.place_id,
    p.photo_url,
    (SELECT COUNT(*)::int FROM post_likes l WHERE l.post_id = p.id) AS like_count,
    (SELECT COUNT(*)::int FROM post_comments c WHERE c.post_id = p.id) AS comment_count,
    CASE
      WHEN $1::text IS NULL THEN false
      ELSE EXISTS (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = $1)
    END AS liked_by_me,
    p.reviewed_by,
    p.reviewed_at,
    p.rejection_reason,
    p.created_at
  FROM posts p
  JOIN users u ON u.id = p.author_id
`;

function toPostRecord(row: PostRow): PostRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    authorId: row.author_id,
    authorDisplayName: row.display_name,
    authorRole: row.role,
    content: row.content,
    placeId: row.place_id,
    photoUrl: row.photo_url,
    likeCount: Number(row.like_count),
    commentCount: Number(row.comment_count),
    likedByMe: row.liked_by_me,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at === null ? null : new Date(row.reviewed_at),
    rejectionReason: row.rejection_reason,
    createdAt: new Date(row.created_at),
  };
}

function toCommentRecord(row: CommentRow): PostCommentRecord {
  return {
    id: row.id,
    postId: row.post_id,
    authorId: row.author_id,
    authorDisplayName: row.display_name,
    authorRole: row.role,
    content: row.content,
    createdAt: new Date(row.created_at),
  };
}

export class PostgresPostRepository implements PostRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async create(input: CreatePostInput): Promise<PostRecord> {
    await this.#db.query(
      `INSERT INTO posts (id, author_id, kind, status, content, place_id, photo_url, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.id,
        input.authorId,
        input.kind,
        input.status,
        input.content,
        input.placeId,
        input.photoUrl,
        input.createdAt,
      ],
    );
    const created = await this.findById(input.id, input.authorId);
    if (created === null) throw new Error('posts insert returned no row');
    return created;
  }

  async findById(id: string, viewerUserId: string | null): Promise<PostRecord | null> {
    const [row] = await this.#db.query<PostRow>(`${POST_SELECT} WHERE p.id = $2`, [
      viewerUserId,
      id,
    ]);
    return row === undefined ? null : toPostRecord(row);
  }

  async list(filter: ListPostsFilter, viewerUserId: string | null): Promise<PostRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [viewerUserId];
    if (filter.kind !== undefined) {
      params.push(filter.kind);
      conditions.push(`p.kind = $${String(params.length)}`);
    }
    if (filter.status !== undefined) {
      params.push(filter.status);
      conditions.push(`p.status = $${String(params.length)}`);
    }
    if (filter.authorId !== undefined) {
      params.push(filter.authorId);
      conditions.push(`p.author_id = $${String(params.length)}`);
    }
    if (filter.placeId !== undefined) {
      params.push(filter.placeId);
      conditions.push(`p.place_id = $${String(params.length)}`);
    }
    params.push(filter.limit);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await this.#db.query<PostRow>(
      `${POST_SELECT} ${whereClause} ORDER BY p.created_at DESC, p.id ASC LIMIT $${String(params.length)}`,
      params,
    );
    return rows.map(toPostRecord);
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.#db.query<{ id: string }>(
      'DELETE FROM posts WHERE id = $1 RETURNING id',
      [id],
    );
    return rows.length > 0;
  }

  async moderate(
    id: string,
    input: ModeratePostInput,
    viewerUserId: string | null,
  ): Promise<PostRecord | null> {
    const rows = await this.#db.query<{ id: string }>(
      `UPDATE posts
       SET status = $2, reviewed_by = $3, reviewed_at = $4, rejection_reason = $5
       WHERE id = $1
       RETURNING id`,
      [id, input.status, input.reviewedBy, input.reviewedAt, input.rejectionReason],
    );
    if (rows.length === 0) return null;
    return this.findById(id, viewerUserId);
  }

  async like(postId: string, userId: string, now: Date): Promise<number> {
    await this.#db.query(
      `INSERT INTO post_likes (post_id, user_id, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (post_id, user_id) DO NOTHING`,
      [postId, userId, now],
    );
    const [row] = await this.#db.query<{ count: string | number }>(
      'SELECT COUNT(*)::int AS count FROM post_likes WHERE post_id = $1',
      [postId],
    );
    return Number(row?.count ?? 0);
  }

  async unlike(postId: string, userId: string): Promise<number> {
    await this.#db.query('DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2', [
      postId,
      userId,
    ]);
    const [row] = await this.#db.query<{ count: string | number }>(
      'SELECT COUNT(*)::int AS count FROM post_likes WHERE post_id = $1',
      [postId],
    );
    return Number(row?.count ?? 0);
  }

  async listComments(postId: string): Promise<PostCommentRecord[]> {
    const rows = await this.#db.query<CommentRow>(
      `SELECT c.id, c.post_id, c.author_id, u.display_name, u.role, c.content, c.created_at
       FROM post_comments c
       JOIN users u ON u.id = c.author_id
       WHERE c.post_id = $1
       ORDER BY c.created_at ASC, c.id ASC`,
      [postId],
    );
    return rows.map(toCommentRecord);
  }

  async createComment(input: CreateCommentInput): Promise<PostCommentRecord> {
    const [row] = await this.#db.query<CommentRow>(
      `WITH inserted AS (
         INSERT INTO post_comments (id, post_id, author_id, content, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, post_id, author_id, content, created_at
       )
       SELECT c.id, c.post_id, c.author_id, u.display_name, u.role, c.content, c.created_at
       FROM inserted c
       JOIN users u ON u.id = c.author_id`,
      [input.id, input.postId, input.authorId, input.content, input.createdAt],
    );
    if (row === undefined) throw new Error('post_comments insert returned no row');
    return toCommentRecord(row);
  }
}
