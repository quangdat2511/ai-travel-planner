// The value lists of docs/contract/get-places.md, section 3. They hold the values of the
// shared dataset in data/. A new value goes into the contract first (section 5).

export const PLACE_TYPES = [
  'museum',
  'landmark',
  'religious_site',
  'park_nature',
  'entertainment',
  'art_culture',
  'shopping_mall',
  'market',
  'street_food',
  'restaurant',
  'cafe',
  'nightlife',
] as const;
export type PlaceType = (typeof PLACE_TYPES)[number];

/** The Vietnamese name of each type, as the dataset writes it in `category_vi`. */
export const TYPE_NAMES: Readonly<Record<PlaceType, string>> = {
  museum: 'Bảo tàng',
  landmark: 'Địa danh & công trình',
  religious_site: 'Chùa, nhà thờ, đền',
  park_nature: 'Công viên & thiên nhiên',
  entertainment: 'Vui chơi giải trí',
  art_culture: 'Nghệ thuật, workshop & show',
  shopping_mall: 'Trung tâm thương mại',
  market: 'Chợ',
  street_food: 'Ăn vặt & quán bình dân',
  restaurant: 'Nhà hàng',
  cafe: 'Cà phê & trà',
  nightlife: 'Bar & về đêm',
};

// The districts of the dataset: the names from before 1 July 2025, as slugs.
export const DISTRICTS = [
  'quan-1',
  'quan-3',
  'quan-4',
  'quan-5',
  'quan-6',
  'quan-7',
  'quan-8',
  'quan-10',
  'quan-11',
  'binh-tan',
  'binh-thanh',
  'can-gio',
  'cu-chi',
  'go-vap',
  'phu-nhuan',
  'tan-binh',
  'tan-phu',
  'thu-duc',
  'thu-duc-quan-2',
  'thu-duc-quan-9',
] as const;
export type District = (typeof DISTRICTS)[number];

/** The district name that the dataset writes, for each slug. */
export const DISTRICT_NAMES: Readonly<Record<District, string>> = {
  'quan-1': 'Quận 1',
  'quan-3': 'Quận 3',
  'quan-4': 'Quận 4',
  'quan-5': 'Quận 5',
  'quan-6': 'Quận 6',
  'quan-7': 'Quận 7',
  'quan-8': 'Quận 8',
  'quan-10': 'Quận 10',
  'quan-11': 'Quận 11',
  'binh-tan': 'Bình Tân',
  'binh-thanh': 'Bình Thạnh',
  'can-gio': 'Cần Giờ',
  'cu-chi': 'Củ Chi',
  'go-vap': 'Gò Vấp',
  'phu-nhuan': 'Phú Nhuận',
  'tan-binh': 'Tân Bình',
  'tan-phu': 'Tân Phú',
  'thu-duc': 'Thủ Đức',
  'thu-duc-quan-2': 'Thủ Đức (Quận 2)',
  'thu-duc-quan-9': 'Thủ Đức (Quận 9)',
};

export const INTERESTS = [
  'history',
  'culture',
  'art',
  'architecture',
  'religion',
  'nature',
  'photography',
  'food',
  'street_food',
  'cafe',
  'nightlife',
  'shopping',
  'entertainment',
  'local_life',
  'family',
  'music',
  'view',
] as const;
export type Interest = (typeof INTERESTS)[number];

/** What a source page gave the product owners. */
export const SOURCE_COVERS = ['hours', 'prices', 'menu', 'address', 'status'] as const;

/** `poi`: the building or its entrance. `street`: the street only. */
export const PRECISIONS = ['poi', 'street'] as const;

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const SETTINGS = ['indoor', 'outdoor'] as const;
export type Setting = (typeof SETTINGS)[number];

export const ID_PATTERN = /^[a-z0-9-]{1,64}$/;
