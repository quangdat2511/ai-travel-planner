import { apiRequest } from './client.js';
import type { PlaceSummary } from './places.js';

export interface WantToGoItem {
  place: PlaceSummary;
  addedAt: string;
}

export interface VisitedPlaceItem {
  place: PlaceSummary;
  visitedAt: string;
}

export interface MyPlacesResponse {
  wantToGo: WantToGoItem[];
  visited: VisitedPlaceItem[];
}

export interface PlaceFlagResponse {
  placeId: string;
  wantToGo: boolean;
  visited: boolean;
  addedAt?: string;
  visitedAt?: string;
}

export interface PlaceReview {
  id: string;
  placeId: string;
  authorId: string;
  authorDisplayName: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlaceReviewsResponse {
  items: PlaceReview[];
  averageRating: number | null;
  reviewCount: number;
}

export function getMyPlaces(signal?: AbortSignal): Promise<MyPlacesResponse> {
  return apiRequest<MyPlacesResponse>('/v1/me/places', signal === undefined ? {} : { signal });
}

export function addWantToGo(placeId: string): Promise<PlaceFlagResponse> {
  return apiRequest<PlaceFlagResponse>(`/v1/me/want-to-go/${encodeURIComponent(placeId)}`, {
    method: 'PUT',
  });
}

export function removeWantToGo(placeId: string): Promise<PlaceFlagResponse> {
  return apiRequest<PlaceFlagResponse>(`/v1/me/want-to-go/${encodeURIComponent(placeId)}`, {
    method: 'DELETE',
  });
}

export function checkInPlace(placeId: string): Promise<PlaceFlagResponse> {
  return apiRequest<PlaceFlagResponse>(`/v1/me/check-ins/${encodeURIComponent(placeId)}`, {
    method: 'PUT',
  });
}

export function getPlaceReviews(
  placeId: string,
  signal?: AbortSignal,
): Promise<PlaceReviewsResponse> {
  return apiRequest<PlaceReviewsResponse>(
    `/v1/places/${encodeURIComponent(placeId)}/reviews`,
    signal === undefined ? {} : { signal },
  );
}

export function submitPlaceReview(
  placeId: string,
  body: { rating: number; comment: string | null },
): Promise<PlaceReview> {
  return apiRequest<PlaceReview>(`/v1/places/${encodeURIComponent(placeId)}/reviews`, {
    method: 'POST',
    body,
  });
}
