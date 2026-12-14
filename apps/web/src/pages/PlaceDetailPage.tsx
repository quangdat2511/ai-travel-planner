import { useEffect, useState } from 'react';
import {
  formatVnd,
  getPlaceDetail,
  type OpeningInterval,
  type PlaceDetail,
  type PlaceMenuItem,
  WEEKDAY_ROWS,
} from '../api/places.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export interface PlaceDetailPageProps {
  placeId: string;
  onBack: () => void;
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

export function PlaceDetailPage({ placeId, onBack }: PlaceDetailPageProps) {
  const [state, setState] = useState<{
    loadedId: string | null;
    place: PlaceDetail | null;
    error: unknown;
  }>({ loadedId: null, place: null, error: null });

  useEffect(() => {
    const controller = new AbortController();
    void getPlaceDetail(placeId, controller.signal)
      .then((detail) => {
        setState({ loadedId: placeId, place: detail, error: null });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState({ loadedId: placeId, place: null, error: err });
      });
    return () => {
      controller.abort();
    };
  }, [placeId]);

  const loading = state.loadedId !== placeId;
  const place = loading ? null : state.place;
  const error = loading ? null : state.error;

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
              </div>
              <h1 id="place-detail-heading">{place.name}</h1>
              {place.nameEn !== null && <p className="place-en">{place.nameEn}</p>}
              <p>{place.description}</p>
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
                <img src={place.photo.url} alt={place.name} />
                <figcaption className="muted-text">Nguồn ảnh: {place.photo.credit}</figcaption>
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
