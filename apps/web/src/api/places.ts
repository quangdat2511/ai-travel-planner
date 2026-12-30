import { apiRequest } from './client.js';

export const PLACE_TYPE_OPTIONS = [
  { value: 'museum', label: 'Bảo tàng' },
  { value: 'landmark', label: 'Địa danh & công trình' },
  { value: 'religious_site', label: 'Chùa, nhà thờ, đền' },
  { value: 'park_nature', label: 'Công viên & thiên nhiên' },
  { value: 'entertainment', label: 'Vui chơi giải trí' },
  { value: 'art_culture', label: 'Nghệ thuật, workshop & show' },
  { value: 'shopping_mall', label: 'Trung tâm thương mại' },
  { value: 'market', label: 'Chợ' },
  { value: 'street_food', label: 'Ăn vặt & quán bình dân' },
  { value: 'restaurant', label: 'Nhà hàng' },
  { value: 'cafe', label: 'Cà phê & trà' },
  { value: 'nightlife', label: 'Bar & về đêm' },
] as const;

export const DISTRICT_OPTIONS = [
  { value: 'quan-1', label: 'Quận 1' },
  { value: 'quan-3', label: 'Quận 3' },
  { value: 'quan-4', label: 'Quận 4' },
  { value: 'quan-5', label: 'Quận 5' },
  { value: 'quan-6', label: 'Quận 6' },
  { value: 'quan-7', label: 'Quận 7' },
  { value: 'quan-8', label: 'Quận 8' },
  { value: 'quan-10', label: 'Quận 10' },
  { value: 'quan-11', label: 'Quận 11' },
  { value: 'binh-tan', label: 'Bình Tân' },
  { value: 'binh-thanh', label: 'Bình Thạnh' },
  { value: 'can-gio', label: 'Cần Giờ' },
  { value: 'cu-chi', label: 'Củ Chi' },
  { value: 'go-vap', label: 'Gò Vấp' },
  { value: 'phu-nhuan', label: 'Phú Nhuận' },
  { value: 'tan-binh', label: 'Tân Bình' },
  { value: 'tan-phu', label: 'Tân Phú' },
  { value: 'thu-duc', label: 'Thủ Đức' },
  { value: 'thu-duc-quan-2', label: 'Thủ Đức (Quận 2)' },
  { value: 'thu-duc-quan-9', label: 'Thủ Đức (Quận 9)' },
] as const;

export const PRICE_LEVEL_OPTIONS = [
  { value: 1, label: 'Mức 1 — Dưới 50.000 ₫' },
  { value: 2, label: 'Mức 2 — 50.000 đến 149.999 ₫' },
  { value: 3, label: 'Mức 3 — 150.000 đến 399.999 ₫' },
  { value: 4, label: 'Mức 4 — Từ 400.000 ₫ trở lên' },
] as const;

export const WEEKDAY_ROWS = [
  { key: 'mon', label: 'Thứ Hai' },
  { key: 'tue', label: 'Thứ Ba' },
  { key: 'wed', label: 'Thứ Tư' },
  { key: 'thu', label: 'Thứ Năm' },
  { key: 'fri', label: 'Thứ Sáu' },
  { key: 'sat', label: 'Thứ Bảy' },
  { key: 'sun', label: 'Chủ Nhật' },
] as const;

export type WeekdayKey = (typeof WEEKDAY_ROWS)[number]['key'];

export interface OpeningInterval {
  open: string;
  close: string;
}

export type WeeklyHours = Record<WeekdayKey, OpeningInterval[]>;

export interface PlaceSource {
  url: string;
  covers: string[];
}

export interface PlacePhoto {
  url: string;
  credit: string;
  /** The page of the photo, with the full licence. */
  pageUrl: string;
  /** The photo shows another place of the same type. */
  illustration: boolean;
}

export interface PlaceSummary {
  id: string;
  name: string;
  nameEn: string | null;
  type: string;
  typeName: string;
  district: string;
  districtName: string;
  address: string;
  location: { lat: number; lng: number; precision: 'poi' | 'street' };
  description: string;
  setting: 'indoor' | 'outdoor';
  priceLevel: number;
  ticketPriceVnd: number;
  typicalDurationMin: number;
  openingHours: WeeklyHours | null;
  openingHoursNote: string | null;
  interests: string[];
  status: 'checked' | 'incomplete';
  photo: PlacePhoto | null;
  sources: PlaceSource[];
  checkedOn: string;
  me?: { wantToGo: boolean; visited: boolean };
  group?: { memberCount: number; wantToGoCount: number; visitedCount: number };
}

export interface PlaceMenuItem {
  itemId: string;
  name: string;
  kind: 'ticket' | 'food' | 'drink' | 'service';
  priceVnd: number;
}

export interface PlaceDetailReview {
  id: string;
  placeId: string;
  authorId: string;
  authorDisplayName: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlaceDetail extends PlaceSummary {
  menu: PlaceMenuItem[];
  reviews?: {
    items: PlaceDetailReview[];
    averageRating: number | null;
    reviewCount: number;
  };
}

export interface PlacesPage {
  items: PlaceSummary[];
  nextCursor: string | null;
}

export interface SearchPlacesParams {
  types?: string[];
  districts?: string[];
  priceLevels?: number[];
  q?: string;
  openAt?: string;
  cursor?: string;
  limit?: number;
}

export function formatVnd(amountVnd: number): string {
  if (amountVnd === 0) return 'Miễn phí (0 ₫)';
  return `${amountVnd.toLocaleString('vi-VN')} ₫`;
}

export function buildPlacesQueryString(params: SearchPlacesParams): string {
  const search = new URLSearchParams();
  if (params.types !== undefined && params.types.length > 0) {
    search.set('type', params.types.join(','));
  }
  if (params.districts !== undefined && params.districts.length > 0) {
    search.set('district', params.districts.join(','));
  }
  if (params.priceLevels !== undefined && params.priceLevels.length > 0) {
    search.set('priceLevel', params.priceLevels.join(','));
  }
  if (params.q !== undefined && params.q.trim() !== '') {
    search.set('q', params.q.trim());
  }
  if (params.openAt !== undefined && params.openAt !== '') {
    search.set('openAt', params.openAt);
  }
  if (params.limit !== undefined) {
    search.set('limit', String(params.limit));
  }
  if (params.cursor !== undefined && params.cursor !== '') {
    search.set('cursor', params.cursor);
  }
  const qs = search.toString();
  return qs === '' ? '/v1/places' : `/v1/places?${qs}`;
}

export async function searchPlaces(
  params: SearchPlacesParams,
  signal?: AbortSignal,
): Promise<PlacesPage> {
  const path = buildPlacesQueryString(params);
  return apiRequest<PlacesPage>(path, signal === undefined ? {} : { signal });
}

export async function getPlaceDetail(placeId: string, signal?: AbortSignal): Promise<PlaceDetail> {
  const encodedId = encodeURIComponent(placeId);
  return apiRequest<PlaceDetail>(`/v1/places/${encodedId}`, signal === undefined ? {} : { signal });
}
