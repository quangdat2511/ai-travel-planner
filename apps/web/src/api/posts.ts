import { apiRequest } from './client.js';

export type PostKind = 'moment' | 'ad';
export type PostStatus = 'pending' | 'approved' | 'rejected';
export type PostAuthorRole = 'traveler' | 'business' | 'admin';

export interface PostItem {
  id: string;
  kind: PostKind;
  status: PostStatus;
  authorId: string;
  authorDisplayName: string;
  authorRole: PostAuthorRole;
  content: string;
  placeId: string | null;
  placeName: string | null;
  photoUrl: string | null;
  likeCount: number;
  commentCount: number;
  likedByMe: boolean;
  reviewedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

export interface PostComment {
  id: string;
  postId: string;
  authorId: string;
  authorDisplayName: string;
  authorRole: PostAuthorRole;
  content: string;
  createdAt: string;
}

export interface ListPostsParams {
  kind?: PostKind;
  status?: PostStatus;
  mine?: boolean;
  placeId?: string;
  limit?: number;
}

export interface CreatePostPayload {
  kind?: PostKind;
  content: string;
  placeId?: string | null;
  photoUrl?: string | null;
}

export interface LikePostResponse {
  postId: string;
  likedByMe: boolean;
  likeCount: number;
}

export function listPosts(
  params: ListPostsParams = {},
  signal?: AbortSignal,
): Promise<{ items: PostItem[] }> {
  const qs = new URLSearchParams();
  if (params.kind !== undefined) qs.set('kind', params.kind);
  if (params.status !== undefined) qs.set('status', params.status);
  if (params.mine === true) qs.set('mine', 'true');
  if (params.placeId !== undefined) qs.set('placeId', params.placeId);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  const query = qs.toString();
  const path = query === '' ? '/v1/posts' : `/v1/posts?${query}`;
  return apiRequest<{ items: PostItem[] }>(path, signal === undefined ? {} : { signal });
}

export function createPost(payload: CreatePostPayload): Promise<PostItem> {
  return apiRequest<PostItem>('/v1/posts', {
    method: 'POST',
    body: payload,
  });
}

export function deletePost(postId: string): Promise<undefined> {
  return apiRequest<undefined>(`/v1/posts/${encodeURIComponent(postId)}`, {
    method: 'DELETE',
  });
}

export function approvePost(postId: string): Promise<PostItem> {
  return apiRequest<PostItem>(`/v1/posts/${encodeURIComponent(postId)}/approve`, {
    method: 'POST',
  });
}

export function rejectPost(postId: string, reason?: string | null): Promise<PostItem> {
  return apiRequest<PostItem>(`/v1/posts/${encodeURIComponent(postId)}/reject`, {
    method: 'POST',
    body: reason === undefined ? {} : { reason },
  });
}

export function likePost(postId: string): Promise<LikePostResponse> {
  return apiRequest<LikePostResponse>(`/v1/posts/${encodeURIComponent(postId)}/like`, {
    method: 'PUT',
  });
}

export function unlikePost(postId: string): Promise<LikePostResponse> {
  return apiRequest<LikePostResponse>(`/v1/posts/${encodeURIComponent(postId)}/like`, {
    method: 'DELETE',
  });
}

export function listPostComments(
  postId: string,
  signal?: AbortSignal,
): Promise<{ items: PostComment[] }> {
  return apiRequest<{ items: PostComment[] }>(
    `/v1/posts/${encodeURIComponent(postId)}/comments`,
    signal === undefined ? {} : { signal },
  );
}

export function createPostComment(postId: string, content: string): Promise<PostComment> {
  return apiRequest<PostComment>(`/v1/posts/${encodeURIComponent(postId)}/comments`, {
    method: 'POST',
    body: { content },
  });
}
