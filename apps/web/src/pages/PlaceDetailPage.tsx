import { StarIcon } from '@phosphor-icons/react';
import { type SubmitEvent, useContext, useEffect, useState } from 'react';
import {
  formatVnd,
  getPlaceDetail,
  type OpeningInterval,
  type PlaceDetail,
  type PlaceMenuItem,
  WEEKDAY_ROWS,
} from '../api/places.js';
import {
  addWantToGo,
  checkInPlace,
  getPlaceReviews,
  type PlaceReview,
  removeWantToGo,
  submitPlaceReview,
} from '../api/userPlaces.js';
import { AuthContext } from '../auth/auth-context.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export interface PlaceDetailPageProps {
  placeId: string;
  onBack: () => void;
  onGoToAuth?: () => void;
}

const MENU_KIND_LABELS: Readonly<Record<PlaceMenuItem['kind'], string>> = {
  ticket: 'Vé vào cổng',
  food: 'Món ăn',
  drink: 'Thức uống',
  service: 'Dịch vụ',
};

const COVER_LABELS: Readonly<Record<string, string>> = {
  hours: 'Giờ mở cửa',
  prices: 'Giá',
  menu: 'Thực đơn',
  address: 'Địa chỉ',
  status: 'Trạng thái',
};

function formatIntervals(intervals: OpeningInterval[]): string {
  if (intervals.length === 0) return 'Đóng cửa';
  return intervals.map((interval) => `${interval.open} – ${interval.close}`).join(', ');
}

function osmEmbedUrl(lat: number, lng: number): string {
  const dLng = 0.0045;
  const dLat = 0.0035;
  const bbox = `${String(lng - dLng)},${String(lat - dLat)},${String(lng + dLng)},${String(lat + dLat)}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${String(lat)},${String(lng)}`;
}

function osmLinkUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${String(lat)}&mlon=${String(lng)}#map=17/${String(lat)}/${String(lng)}`;
}

function formatReviewDate(iso: string): string {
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

function RatingStars({ rating }: { rating: number }) {
  return (
    <>
      {[1, 2, 3, 4, 5].map((value) => (
        <StarIcon
          key={value}
          size={15}
          weight={value <= rating ? 'fill' : 'regular'}
          aria-hidden="true"
        />
      ))}
    </>
  );
}

export function PlaceDetailPage({ placeId, onBack, onGoToAuth }: PlaceDetailPageProps) {
  const auth = useContext(AuthContext);
  const authStatus = auth?.status ?? 'anonymous';

  const [state, setState] = useState<{
    loadedId: string | null;
    place: PlaceDetail | null;
    error: unknown;
  }>({ loadedId: null, place: null, error: null });

  const [reviewsState, setReviewsState] = useState<{
    items: PlaceReview[];
    averageRating: number | null;
    reviewCount: number;
  }>({ items: [], averageRating: null, reviewCount: 0 });

  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const [rating, setRating] = useState<number>(5);
  const [comment, setComment] = useState<string>('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<unknown>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getPlaceDetail(placeId, controller.signal)
      .then((detail) => {
        setState({ loadedId: placeId, place: detail, error: null });
        if (detail.reviews !== undefined) {
          setReviewsState(detail.reviews);
        }
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState({ loadedId: placeId, place: null, error: err });
      });
    return () => {
      controller.abort();
    };
  }, [placeId, authStatus]);

  const loading = state.loadedId !== placeId;
  const place = loading ? null : state.place;
  const error = loading ? null : state.error;

  async function handleToggleWantToGo() {
    if (place === null) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = place.me?.wantToGo
        ? await removeWantToGo(place.id)
        : await addWantToGo(place.id);
      setState((prev) =>
        prev.place === null
          ? prev
          : {
              ...prev,
              place: {
                ...prev.place,
                me: { wantToGo: updated.wantToGo, visited: updated.visited },
              },
            },
      );
    } catch (err: unknown) {
      setActionError(err);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCheckIn() {
    if (place === null) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = await checkInPlace(place.id);
      setState((prev) =>
        prev.place === null
          ? prev
          : {
              ...prev,
              place: {
                ...prev.place,
                me: { wantToGo: updated.wantToGo, visited: updated.visited },
              },
            },
      );
    } catch (err: unknown) {
      setActionError(err);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSubmitReview(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (place === null) return;
    setReviewBusy(true);
    setReviewError(null);
    setReviewNotice(null);
    try {
      await submitPlaceReview(place.id, {
        rating,
        comment: comment.trim().length === 0 ? null : comment.trim(),
      });
      const refreshed = await getPlaceReviews(place.id);
      setReviewsState({
        items: refreshed.items,
        averageRating: refreshed.averageRating,
        reviewCount: refreshed.reviewCount,
      });
      setComment('');
      setReviewNotice('Đã lưu đánh giá của bạn.');
    } catch (err: unknown) {
      setReviewError(err);
    } finally {
      setReviewBusy(false);
    }
  }

  return (
    <section className="page-section" aria-label={place?.name ?? 'Chi tiết địa điểm'}>
      <div className="back-row">
        <button type="button" className="btn-secondary" onClick={onBack}>
          ← Quay lại tìm kiếm
        </button>
      </div>

      <ProblemBanner error={error} />

      {loading && (
        <p className="card muted-text" role="status">
          Đang tải chi tiết địa điểm...
        </p>
      )}

      {!loading && place !== null && (
        <div className="detail-stack">
          <header
            className={place.photo === null ? 'card detail-intro' : 'card detail-intro has-photo'}
          >
            <div>
              <div className="place-card-header">
                <span className="badge">{place.typeName}</span>
                <span className="badge badge-muted">{place.districtName}</span>
                <span className="badge badge-muted">
                  {place.setting === 'indoor' ? 'Trong nhà' : 'Ngoài trời'}
                </span>
                {place.me?.wantToGo && <span className="badge badge-want">Muốn đi</span>}
                {place.me?.visited && <span className="badge badge-visited">Đã check-in</span>}
              </div>
              <h1 id="place-detail-heading">{place.name}</h1>
              {place.nameEn !== null && <p className="place-en">{place.nameEn}</p>}
              <p>{place.description}</p>
              <div className="place-user-actions">
                {authStatus === 'authenticated' ? (
                  <>
                    <button
                      type="button"
                      className={place.me?.wantToGo ? 'btn-secondary' : 'btn-primary'}
                      disabled={actionBusy}
                      aria-pressed={place.me?.wantToGo ?? false}
                      onClick={() => {
                        void handleToggleWantToGo();
                      }}
                    >
                      {place.me?.wantToGo ? '✓ Đã lưu muốn đi' : '+ Thêm vào muốn đi'}
                    </button>
                    <button
                      type="button"
                      className={place.me?.visited ? 'btn-secondary' : 'btn-primary'}
                      disabled={actionBusy || place.me?.visited === true}
                      onClick={() => {
                        void handleCheckIn();
                      }}
                    >
                      {place.me?.visited ? '✓ Đã check-in tại đây' : 'Check-in đã đến'}
                    </button>
                  </>
                ) : (
                  <p className="muted-text">
                    {onGoToAuth !== undefined ? (
                      <button type="button" className="btn-secondary" onClick={onGoToAuth}>
                        Đăng nhập để lưu muốn đi &amp; check-in
                      </button>
                    ) : (
                      'Đăng nhập để lưu muốn đi, check-in và đánh giá địa điểm.'
                    )}
                  </p>
                )}
              </div>
              <ProblemBanner error={actionError} />
              <dl className="info-list">
                <div>
                  <dt>Địa chỉ</dt>
                  <dd>{place.address}</dd>
                </div>
                <div>
                  <dt>Mức giá</dt>
                  <dd>Mức {place.priceLevel}</dd>
                </div>
                <div>
                  <dt>Giá vé tham khảo</dt>
                  <dd>{formatVnd(place.ticketPriceVnd)}</dd>
                </div>
                <div>
                  <dt>Thời lượng ghé thăm</dt>
                  <dd>{place.typicalDurationMin} phút</dd>
                </div>
              </dl>
            </div>
            {place.photo !== null && (
              <figure className="place-photo">
                <img
                  src={place.photo.url}
                  alt={place.photo.illustration ? `Ảnh minh họa: ${place.typeName}` : place.name}
                />
                <figcaption className="muted-text">
                  {place.photo.illustration && (
                    <>
                      <strong>Ảnh minh họa một nơi cùng loại, không phải địa điểm này.</strong>{' '}
                    </>
                  )}
                  Nguồn ảnh:{' '}
                  <a href={place.photo.pageUrl} target="_blank" rel="noreferrer">
                    {place.photo.credit}
                  </a>
                </figcaption>
              </figure>
            )}
          </header>

          <section className="card" aria-labelledby="hours-heading">
            <h2 id="hours-heading">Giờ mở cửa từng ngày (UTC+7)</h2>
            {place.openingHours === null ? (
              <p className="muted-text">Chưa có thông tin giờ mở cửa.</p>
            ) : (
              <table className="data-table">
                <tbody>
                  {WEEKDAY_ROWS.map((row) => (
                    <tr key={row.key}>
                      <th scope="row">{row.label}</th>
                      <td>{formatIntervals(place.openingHours?.[row.key] ?? [])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {place.openingHoursNote !== null && (
              <p className="muted-text">Lưu ý: {place.openingHoursNote}</p>
            )}
          </section>

          <section className="card" aria-labelledby="menu-heading">
            <h2 id="menu-heading">Thực đơn &amp; Giá vé</h2>
            {place.menu.length === 0 ? (
              <p className="muted-text">Chưa có dữ liệu thực đơn cho địa điểm này.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Món / Dịch vụ</th>
                    <th scope="col">Phân loại</th>
                    <th scope="col">Giá</th>
                  </tr>
                </thead>
                <tbody>
                  {place.menu.map((item) => (
                    <tr key={item.itemId}>
                      <td>{item.name}</td>
                      <td>{MENU_KIND_LABELS[item.kind]}</td>
                      <td>{formatVnd(item.priceVnd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card detail-map" aria-labelledby="map-heading">
            <h2 id="map-heading">Bản đồ OpenStreetMap</h2>
            <p className="muted-text">
              Tọa độ: {place.location.lat.toFixed(6)}, {place.location.lng.toFixed(6)} (
              {place.location.precision === 'poi'
                ? 'Chính xác đến cổng/tòa nhà'
                : 'Chính xác theo tuyến đường'}
              )
            </p>
            <div className="map-frame-wrap">
              <iframe
                title={`Bản đồ ${place.name}`}
                src={osmEmbedUrl(place.location.lat, place.location.lng)}
                className="osm-frame"
                loading="lazy"
              />
            </div>
            <p className="map-attribution">
              <a
                href={osmLinkUrl(place.location.lat, place.location.lng)}
                target="_blank"
                rel="noreferrer"
              >
                Mở trên OpenStreetMap
              </a>{' '}
              · Dữ liệu bản đồ © OpenStreetMap contributors (ODbL)
            </p>
          </section>

          <section className="card detail-reviews" aria-labelledby="reviews-heading">
            <div className="section-heading-row">
              <div>
                <h2 id="reviews-heading">Đánh giá từ người đã check-in</h2>
                <p className="muted-text">
                  {reviewsState.reviewCount === 0
                    ? 'Chưa có đánh giá nào.'
                    : `Điểm trung bình: ${String(reviewsState.averageRating)} / 5 (${String(reviewsState.reviewCount)} đánh giá)`}
                </p>
              </div>
            </div>

            <div
              className={
                authStatus === 'authenticated' && reviewsState.items.length > 0
                  ? 'reviews-layout has-two-cols'
                  : 'reviews-layout'
              }
            >
              {authStatus === 'authenticated' && (
                <form
                  className="review-form"
                  onSubmit={(event) => {
                    void handleSubmitReview(event);
                  }}
                >
                  {!place.me?.visited && (
                    <p className="muted-text">
                      Lưu ý: Bạn cần check-in tại địa điểm này trước khi gửi đánh giá.
                    </p>
                  )}
                  <div className="field">
                    <span id="review-rating-label">Số sao (1–5)</span>
                    <div
                      className="star-selector"
                      role="radiogroup"
                      aria-labelledby="review-rating-label"
                    >
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          role="radio"
                          aria-checked={rating === star}
                          className={rating >= star ? 'star-btn is-active' : 'star-btn'}
                          aria-label={`${String(star)} sao`}
                          onClick={() => {
                            setRating(star);
                          }}
                        >
                          <StarIcon
                            size={18}
                            weight={rating >= star ? 'fill' : 'regular'}
                            aria-hidden="true"
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="review-comment">Nhận xét (không bắt buộc)</label>
                    <textarea
                      id="review-comment"
                      rows={3}
                      maxLength={1000}
                      placeholder="Chia sẻ trải nghiệm của bạn sau khi ghé thăm..."
                      value={comment}
                      onChange={(event) => {
                        setComment(event.target.value);
                      }}
                    />
                  </div>
                  <ProblemBanner error={reviewError} />
                  {reviewNotice !== null && (
                    <p className="muted-text" role="status">
                      {reviewNotice}
                    </p>
                  )}
                  <div className="form-actions">
                    <button type="submit" className="btn-primary" disabled={reviewBusy}>
                      {reviewBusy ? 'Đang gửi...' : 'Gửi đánh giá'}
                    </button>
                  </div>
                </form>
              )}

              {reviewsState.items.length > 0 && (
                <ul className="review-list">
                  {reviewsState.items.map((rev) => (
                    <li key={rev.id} className="review-item">
                      <div className="review-item-header">
                        <strong>{rev.authorDisplayName}</strong>
                        <span
                          className="review-stars"
                          aria-label={`${String(rev.rating)} trên 5 sao`}
                        >
                          <RatingStars rating={rev.rating} />
                        </span>
                        <span className="muted-text">{formatReviewDate(rev.updatedAt)}</span>
                      </div>
                      {rev.comment !== null && <p>{rev.comment}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="card detail-sources" aria-labelledby="sources-heading">
            <h2 id="sources-heading">Nguồn dữ liệu</h2>
            <p className="muted-text">Kiểm tra lần cuối vào ngày {place.checkedOn}.</p>
            <ul className="source-list">
              {place.sources.map((source) => (
                <li key={source.url}>
                  <a href={source.url} target="_blank" rel="noreferrer">
                    {source.url}
                  </a>{' '}
                  <span className="muted-text">
                    ({source.covers.map((item) => COVER_LABELS[item] ?? item).join(', ')})
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </section>
  );
}
