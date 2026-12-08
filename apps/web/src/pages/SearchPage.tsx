import { type SubmitEvent, useEffect, useState } from 'react';
import {
  DISTRICT_OPTIONS,
  formatVnd,
  PLACE_TYPE_OPTIONS,
  type PlaceSummary,
  PRICE_LEVEL_OPTIONS,
  searchPlaces,
  type SearchPlacesParams,
} from '../api/places.js';
import { ApiProblemError } from '../api/problem.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export interface SearchPageProps {
  onSelectPlace: (placeId: string) => void;
}

type OpenAtMode = 'any' | 'now' | 'custom';

function defaultSaturdayDate(): string {
  const now = new Date();
  const day = now.getDay();
  const daysUntilSaturday = (6 - day + 7) % 7;
  const target = new Date(now.getTime() + daysUntilSaturday * 86_400_000);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const date = String(target.getDate()).padStart(2, '0');
  return `${String(year)}-${month}-${date}`;
}

export function SearchPage({ onSelectPlace }: SearchPageProps) {
  const [q, setQ] = useState('');
  const [selectedType, setSelectedType] = useState('');
  const [selectedDistrict, setSelectedDistrict] = useState('');
  const [selectedPriceLevel, setSelectedPriceLevel] = useState('');
  const [openAtMode, setOpenAtMode] = useState<OpenAtMode>('any');
  const [openDate, setOpenDate] = useState(defaultSaturdayDate);
  const [openTime, setOpenTime] = useState('12:30');

  const [activeParams, setActiveParams] = useState<SearchPlacesParams>({});
  const [items, setItems] = useState<PlaceSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();
    void searchPlaces(activeParams, controller.signal)
      .then((page) => {
        setItems(page.items);
        setNextCursor(page.nextCursor);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err);
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [activeParams]);

  function buildParams(): SearchPlacesParams {
    const params: SearchPlacesParams = {};
    if (q.trim() !== '') params.q = q.trim();
    if (selectedType !== '') params.types = [selectedType];
    if (selectedDistrict !== '') params.districts = [selectedDistrict];
    if (selectedPriceLevel !== '') params.priceLevels = [Number(selectedPriceLevel)];
    if (openAtMode === 'now') {
      params.openAt = 'now';
    } else if (openAtMode === 'custom' && openDate !== '' && openTime !== '') {
      params.openAt = `${openDate}T${openTime}:00+07:00`;
    }
    return params;
  }

  function handleSearch(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setActiveParams(buildParams());
  }

  function handleReset() {
    setQ('');
    setSelectedType('');
    setSelectedDistrict('');
    setSelectedPriceLevel('');
    setOpenAtMode('any');
    setOpenDate(defaultSaturdayDate());
    setOpenTime('12:30');
    setLoading(true);
    setError(null);
    setActiveParams({});
  }

  async function handleLoadMore() {
    if (nextCursor === null) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await searchPlaces({ ...activeParams, cursor: nextCursor });
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      if (err instanceof ApiProblemError && err.kind === 'invalidCursor') {
        setError(err);
        const firstPage = await searchPlaces(activeParams);
        setItems(firstPage.items);
        setNextCursor(firstPage.nextCursor);
      } else {
        setError(err);
      }
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="page-section" aria-labelledby="search-heading">
      <h1 id="search-heading">Tìm kiếm địa điểm tại TP.HCM</h1>

      <form className="card filter-form" onSubmit={handleSearch}>
        <div className="filter-grid">
          <div className="field">
            <label htmlFor="search-q">Từ khóa</label>
            <input
              id="search-q"
              type="search"
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
              }}
              placeholder="Tên quán, bảo tàng, công viên..."
            />
          </div>

          <div className="field">
            <label htmlFor="search-type">Loại địa điểm</label>
            <select
              id="search-type"
              value={selectedType}
              onChange={(event) => {
                setSelectedType(event.target.value);
              }}
            >
              <option value="">Tất cả loại</option>
              {PLACE_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="search-district">Quận / Thành phố</label>
            <select
              id="search-district"
              value={selectedDistrict}
              onChange={(event) => {
                setSelectedDistrict(event.target.value);
              }}
            >
              <option value="">Tất cả quận</option>
              {DISTRICT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="search-price">Mức giá</label>
            <select
              id="search-price"
              value={selectedPriceLevel}
              onChange={(event) => {
                setSelectedPriceLevel(event.target.value);
              }}
            >
              <option value="">Tất cả mức giá</option>
              {PRICE_LEVEL_OPTIONS.map((option) => (
                <option key={option.value} value={String(option.value)}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="search-open-mode">Giờ mở cửa</label>
            <select
              id="search-open-mode"
              value={openAtMode}
              onChange={(event) => {
                setOpenAtMode(event.target.value as OpenAtMode);
              }}
            >
              <option value="any">Bất kỳ lúc nào</option>
              <option value="now">Đang mở lúc này</option>
              <option value="custom">Mở lúc (chọn ngày và giờ)</option>
            </select>
          </div>

          {openAtMode === 'custom' && (
            <>
              <div className="field">
                <label htmlFor="search-open-date">Ngày</label>
                <input
                  id="search-open-date"
                  type="date"
                  required
                  value={openDate}
                  onChange={(event) => {
                    setOpenDate(event.target.value);
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="search-open-time">Giờ (UTC+7)</label>
                <input
                  id="search-open-time"
                  type="time"
                  required
                  value={openTime}
                  onChange={(event) => {
                    setOpenTime(event.target.value);
                  }}
                />
              </div>
            </>
          )}
        </div>

        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={loading}>
            {loading ? 'Đang tìm...' : 'Tìm kiếm'}
          </button>
          <button type="button" className="btn-secondary" onClick={handleReset}>
            Xóa bộ lọc
          </button>
        </div>
      </form>

      <ProblemBanner error={error} />

      {loading && items.length === 0 ? (
        <p className="muted-text">Đang tải danh sách địa điểm...</p>
      ) : items.length === 0 ? (
        <div className="card">
          <p>Không tìm thấy địa điểm nào phù hợp với bộ lọc hiện tại.</p>
        </div>
      ) : (
        <>
          <p className="results-meta">Đang hiển thị {items.length} địa điểm</p>
          <div className="place-grid">
            {items.map((place) => (
              <article key={place.id} className="card place-card">
                <div className="place-card-header">
                  <span className="badge">{place.typeName}</span>
                  <span className="badge badge-muted">{place.districtName}</span>
                </div>
                <h2>{place.name}</h2>
                {place.nameEn !== null && <p className="place-en">{place.nameEn}</p>}
                <p className="place-desc">{place.description}</p>
                <p className="place-meta">
                  Mức giá {place.priceLevel} · Vé: {formatVnd(place.ticketPriceVnd)} ·{' '}
                  {place.setting === 'indoor' ? 'Trong nhà' : 'Ngoài trời'}
                </p>
                <p className="place-address">{place.address}</p>
                <div className="place-card-actions">
                  <a
                    href={`/places/${encodeURIComponent(place.id)}`}
                    className="btn-secondary"
                    onClick={(event) => {
                      event.preventDefault();
                      onSelectPlace(place.id);
                    }}
                  >
                    Xem chi tiết &amp; menu
                  </a>
                </div>
              </article>
            ))}
          </div>

          {nextCursor !== null && (
            <div className="pagination-bar">
              <button
                type="button"
                className="btn-secondary"
                disabled={loadingMore}
                onClick={() => {
                  void handleLoadMore();
                }}
              >
                {loadingMore ? 'Đang tải thêm...' : 'Xem trang sau'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
