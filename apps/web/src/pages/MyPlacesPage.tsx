import { useCallback, useEffect, useState } from 'react';
import { formatVnd } from '../api/places.js';
import {
  checkInPlace,
  getMyPlaces,
  removeWantToGo,
  type VisitedPlaceItem,
  type WantToGoItem,
} from '../api/userPlaces.js';
import { useAuth } from '../auth/useAuth.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export interface MyPlacesPageProps {
  onGoToAuth: () => void;
  onOpenPlace: (placeId: string) => void;
  onExplore: () => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function computeBounds(items: VisitedPlaceItem[]) {
  if (items.length === 0) {
    return { minLat: 10.74, maxLat: 10.81, minLng: 106.66, maxLng: 106.74 };
  }
  const lats = items.map((item) => item.place.location.lat);
  const lngs = items.map((item) => item.place.location.lng);
  let minLat = Math.min(...lats);
  let maxLat = Math.max(...lats);
  let minLng = Math.min(...lngs);
  let maxLng = Math.max(...lngs);
  const minSpan = 0.04;
  if (maxLat - minLat < minSpan) {
    const mid = (minLat + maxLat) / 2;
    minLat = mid - minSpan / 2;
    maxLat = mid + minSpan / 2;
  }
  if (maxLng - minLng < minSpan) {
    const mid = (minLng + maxLng) / 2;
    minLng = mid - minSpan / 2;
    maxLng = mid + minSpan / 2;
  }
  const padLat = (maxLat - minLat) * 0.18;
  const padLng = (maxLng - minLng) * 0.18;
  return {
    minLat: minLat - padLat,
    maxLat: maxLat + padLat,
    minLng: minLng - padLng,
    maxLng: maxLng + padLng,
  };
}

function osmEmbedUrl(lat: number, lng: number): string {
  const dLng = 0.0045;
  const dLat = 0.0035;
  const bbox = `${String(lng - dLng)},${String(lat - dLat)},${String(lng + dLng)},${String(lat + dLat)}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${String(lat)},${String(lng)}`;
}

export function MyPlacesPage({ onGoToAuth, onOpenPlace, onExplore }: MyPlacesPageProps) {
  const { status, session } = useAuth();
  const [wantToGo, setWantToGo] = useState<WantToGoItem[]>([]);
  const [visited, setVisited] = useState<VisitedPlaceItem[]>([]);
  const [selectedVisitedId, setSelectedVisitedId] = useState<string | null>(null);
  const [loadedForUserId, setLoadedForUserId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const userId = session?.id ?? null;
  // True until the first answer for this account, also when that answer is an error.
  const loading = loadedForUserId !== userId;

  const loadPlaces = useCallback(async (signal?: AbortSignal) => {
    const data = await getMyPlaces(signal);
    setWantToGo(data.wantToGo);
    setVisited(data.visited);
    setSelectedVisitedId((prev) => {
      if (prev !== null && data.visited.some((item) => item.place.id === prev)) return prev;
      return data.visited[0]?.place.id ?? null;
    });
  }, []);

  useEffect(() => {
    if (status !== 'authenticated' || userId === null) return;
    const controller = new AbortController();
    void getMyPlaces(controller.signal)
      .then((data) => {
        setWantToGo(data.wantToGo);
        setVisited(data.visited);
        setSelectedVisitedId((prev) => {
          if (prev !== null && data.visited.some((item) => item.place.id === prev)) return prev;
          return data.visited[0]?.place.id ?? null;
        });
        setError(null);
        setLoadedForUserId(userId);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err);
        setLoadedForUserId(userId);
      });
    return () => {
      controller.abort();
    };
  }, [status, userId]);

  async function handleCheckInFromList(placeId: string) {
    setBusyId(placeId);
    setError(null);
    try {
      await checkInPlace(placeId);
      await loadPlaces();
      setSelectedVisitedId(placeId);
    } catch (err: unknown) {
      setError(err);
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemoveWantToGo(placeId: string) {
    setBusyId(placeId);
    setError(null);
    try {
      await removeWantToGo(placeId);
      await loadPlaces();
    } catch (err: unknown) {
      setError(err);
    } finally {
      setBusyId(null);
    }
  }

  if (status === 'loading') {
    return (
      <section className="page-section" aria-label="Địa điểm của bạn">
        <p className="card muted-text" role="status">
          Đang kiểm tra phiên đăng nhập...
        </p>
      </section>
    );
  }

  if (status === 'anonymous') {
    return (
      <section className="page-section" aria-label="Địa điểm của bạn">
        <div className="card">
          <h1>Địa điểm của bạn</h1>
          <p className="muted-text">
            Đăng nhập để lưu địa điểm muốn đi, check-in những nơi đã ghé thăm và xem bản đồ hành
            trình của bạn tại TP.HCM.
          </p>
          <div className="form-actions">
            <button type="button" className="btn-primary" onClick={onGoToAuth}>
              Đăng nhập / Đăng ký
            </button>
          </div>
        </div>
      </section>
    );
  }

  const bounds = computeBounds(visited);
  const selectedVisited =
    visited.find((item) => item.place.id === selectedVisitedId) ?? visited[0] ?? null;

  return (
    <section className="page-section" aria-label="Địa điểm của bạn">
      <header className="page-header">
        <h1>Địa điểm của bạn</h1>
        <p className="muted-text">
          Theo dõi danh sách muốn đi, check-in các địa điểm đã đến và xem lại bản đồ hành trình.
        </p>
      </header>

      <ProblemBanner error={error} />

      {loading && (
        <p className="card muted-text" role="status">
          Đang tải danh sách địa điểm...
        </p>
      )}

      {!loading && (
        <div className="my-places-stack">
          <section className="card" aria-labelledby="visited-map-heading">
            <div className="section-heading-row">
              <div>
                <h2 id="visited-map-heading">Bản đồ các nơi đã đến ({visited.length})</h2>
                <p className="muted-text">
                  Chọn một điểm ghim trên bản đồ để xem chi tiết địa điểm và thời gian check-in.
                </p>
              </div>
              <button type="button" className="btn-secondary" onClick={onExplore}>
                + Tìm thêm địa điểm
              </button>
            </div>

            {visited.length === 0 ? (
              <div className="empty-box">
                <p className="muted-text">Bạn chưa check-in địa điểm nào.</p>
                <button type="button" className="btn-primary" onClick={onExplore}>
                  Khám phá địa điểm để check-in
                </button>
              </div>
            ) : (
              <div className="visited-map-layout">
                <div
                  className="visited-map-canvas"
                  role="region"
                  aria-label="Bản đồ ghim các địa điểm đã check-in tại TP.HCM"
                >
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="visited-map-grid"
                    aria-hidden="true"
                  >
                    <rect x="0" y="0" width="100" height="100" fill="#eef6f0" />
                    <path
                      d="M 0 68 Q 30 62 52 72 T 100 60"
                      fill="none"
                      stroke="#b9dbc7"
                      strokeWidth="3.5"
                    />
                    <line x1="25" y1="0" x2="25" y2="100" stroke="#d9eadf" strokeWidth="0.5" />
                    <line x1="50" y1="0" x2="50" y2="100" stroke="#d9eadf" strokeWidth="0.5" />
                    <line x1="75" y1="0" x2="75" y2="100" stroke="#d9eadf" strokeWidth="0.5" />
                    <line x1="0" y1="25" x2="100" y2="25" stroke="#d9eadf" strokeWidth="0.5" />
                    <line x1="0" y1="50" x2="100" y2="50" stroke="#d9eadf" strokeWidth="0.5" />
                    <line x1="0" y1="75" x2="100" y2="75" stroke="#d9eadf" strokeWidth="0.5" />
                  </svg>
                  {visited.map((item, idx) => {
                    const x =
                      ((item.place.location.lng - bounds.minLng) /
                        (bounds.maxLng - bounds.minLng)) *
                      100;
                    const y =
                      ((bounds.maxLat - item.place.location.lat) /
                        (bounds.maxLat - bounds.minLat)) *
                      100;
                    const isSelected = selectedVisited?.place.id === item.place.id;
                    return (
                      <button
                        key={item.place.id}
                        type="button"
                        className={isSelected ? 'map-pin is-selected' : 'map-pin'}
                        style={{ left: `${String(x)}%`, top: `${String(y)}%` }}
                        aria-pressed={isSelected}
                        aria-label={`Ghim ${String(idx + 1)}: ${item.place.name} (${item.place.districtName})`}
                        onClick={() => {
                          setSelectedVisitedId(item.place.id);
                        }}
                      >
                        <span className="map-pin-dot">{idx + 1}</span>
                        <span className="map-pin-label">{item.place.name}</span>
                      </button>
                    );
                  })}
                </div>

                {selectedVisited !== null && (
                  <div className="visited-map-detail">
                    <div className="place-card-header">
                      <span className="badge">{selectedVisited.place.typeName}</span>
                      <span className="badge badge-muted">
                        {selectedVisited.place.districtName}
                      </span>
                    </div>
                    <h3>{selectedVisited.place.name}</h3>
                    <p className="muted-text">
                      Đã check-in lúc: {formatDateTime(selectedVisited.visitedAt)}
                    </p>
                    <p className="place-address">{selectedVisited.place.address}</p>
                    <div className="map-frame-wrap">
                      <iframe
                        title={`Bản đồ ${selectedVisited.place.name}`}
                        src={osmEmbedUrl(
                          selectedVisited.place.location.lat,
                          selectedVisited.place.location.lng,
                        )}
                        className="osm-frame"
                        loading="lazy"
                      />
                    </div>
                    <div className="place-card-actions">
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          onOpenPlace(selectedVisited.place.id);
                        }}
                      >
                        Xem chi tiết &amp; Đánh giá
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="card" aria-labelledby="visited-list-heading">
            <h2 id="visited-list-heading">Đã check-in ({visited.length})</h2>
            {visited.length === 0 ? (
              <p className="muted-text">Chưa có địa điểm nào được check-in.</p>
            ) : (
              <div className="place-grid">
                {visited.map((item) => (
                  <article key={item.place.id} className="card place-card">
                    <div className="place-card-header">
                      <span className="badge">{item.place.typeName}</span>
                      <span className="badge badge-muted">{item.place.districtName}</span>
                      <span className="badge badge-visited">Đã đến</span>
                    </div>
                    <h3>{item.place.name}</h3>
                    <p className="muted-text">Check-in: {formatDateTime(item.visitedAt)}</p>
                    <p className="place-address">{item.place.address}</p>
                    <div className="place-card-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          onOpenPlace(item.place.id);
                        }}
                      >
                        Xem chi tiết &amp; Đánh giá
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="card" aria-labelledby="want-to-go-heading">
            <h2 id="want-to-go-heading">Danh sách muốn đi ({wantToGo.length})</h2>
            {wantToGo.length === 0 ? (
              <p className="muted-text">
                Chưa có địa điểm nào trong danh sách muốn đi. Hãy tìm kiếm và lưu những nơi bạn muốn
                ghé thăm.
              </p>
            ) : (
              <div className="place-grid">
                {wantToGo.map((item) => (
                  <article key={item.place.id} className="card place-card">
                    <div className="place-card-header">
                      <span className="badge">{item.place.typeName}</span>
                      <span className="badge badge-muted">{item.place.districtName}</span>
                      {item.place.me?.visited && (
                        <span className="badge badge-visited">Đã đến</span>
                      )}
                    </div>
                    <h3>{item.place.name}</h3>
                    <p className="place-meta">
                      Mức giá {item.place.priceLevel} · Vé: {formatVnd(item.place.ticketPriceVnd)}
                    </p>
                    <p className="place-address">{item.place.address}</p>
                    <div className="place-card-actions">
                      {!item.place.me?.visited && (
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={busyId === item.place.id}
                          onClick={() => {
                            void handleCheckInFromList(item.place.id);
                          }}
                        >
                          Check-in ngay
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busyId === item.place.id}
                        onClick={() => {
                          void handleRemoveWantToGo(item.place.id);
                        }}
                      >
                        Bỏ muốn đi
                      </button>
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => {
                          onOpenPlace(item.place.id);
                        }}
                      >
                        Chi tiết
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
