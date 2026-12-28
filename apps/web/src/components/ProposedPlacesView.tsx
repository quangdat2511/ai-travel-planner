import { useState } from 'react';
import { formatVnd, type PlaceDetail } from '../api/places.js';
import type { Plan } from '../api/plans.js';
import { ProblemBanner } from './ProblemBanner.js';

export interface ProposedPlacesViewProps {
  plan: Plan;
  placeMap: ReadonlyMap<string, PlaceDetail>;
  confirming: boolean;
  error: unknown;
  onConfirm: (pinnedPlaceIds: string[], removedPlaceIds: string[]) => void;
}

export function ProposedPlacesView({
  plan,
  placeMap,
  confirming,
  error,
  onConfirm,
}: ProposedPlacesViewProps) {
  const [pinnedIds, setPinnedIds] = useState<string[]>(plan.pinnedPlaceIds);
  const [removedIds, setRemovedIds] = useState<string[]>(plan.removedPlaceIds);

  const pinnedSet = new Set(pinnedIds);
  const removedSet = new Set(removedIds);
  const keptCount = plan.proposedPlaces.filter((p) => !removedSet.has(p.placeId)).length;

  function togglePin(placeId: string) {
    setRemovedIds((prev) => prev.filter((id) => id !== placeId));
    setPinnedIds((prev) =>
      prev.includes(placeId) ? prev.filter((id) => id !== placeId) : [...prev, placeId],
    );
  }

  function toggleRemove(placeId: string) {
    setPinnedIds((prev) => prev.filter((id) => id !== placeId));
    setRemovedIds((prev) =>
      prev.includes(placeId) ? prev.filter((id) => id !== placeId) : [...prev, placeId],
    );
  }

  return (
    <section className="card planner-step" aria-labelledby="proposed-heading">
      <div className="step-header">
        <div>
          <h2 id="proposed-heading" tabIndex={-1}>
            Bước 2: Đề xuất địa điểm ({plan.proposedPlaces.length})
          </h2>
          <p className="muted-note">
            Ghim địa điểm bắt buộc phải đi hoặc bỏ địa điểm không phù hợp, sau đó bấm{' '}
            <strong>Xác nhận địa điểm</strong>. Chưa xác nhận thì chưa thể tạo lịch trình.
          </p>
        </div>
        <span className="badge badge-private">Riêng tư · Chưa tạo lịch trình</span>
      </div>

      <ProblemBanner error={error} />
      {plan.warnings.length > 0 && (
        <div role="alert" className="warning-banner-red">
          <p className="warning-banner-title">Cảnh báo giới hạn agent</p>
          <ul>
            {plan.warnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {plan.dayFrame !== null && plan.dayFrame !== '' && (
        <p className="day-frame-box">
          <strong>Khung ngày gợi ý:</strong> {plan.dayFrame}
        </p>
      )}

      <div className="proposed-grid">
        {plan.proposedPlaces.map((item) => {
          const place = placeMap.get(item.placeId);
          const isPinned = pinnedSet.has(item.placeId);
          const isRemoved = removedSet.has(item.placeId);
          const scoreLabel =
            typeof item.score === 'number' && Number.isFinite(item.score)
              ? `${item.score.toFixed(1)}/10`
              : null;

          return (
            <article
              key={item.placeId}
              className={`proposed-card ${isPinned ? 'is-pinned' : ''} ${isRemoved ? 'is-removed' : ''}`}
            >
              <div className="proposed-card-top">
                <div>
                  <h3>{place?.name ?? item.placeId}</h3>
                  {place !== undefined && (
                    <p className="place-meta">
                      {place.typeName} · {place.districtName} · {formatVnd(place.ticketPriceVnd)}
                    </p>
                  )}
                </div>
                {scoreLabel !== null && (
                  <span className="badge score-badge" aria-label={`Điểm đề xuất ${scoreLabel}`}>
                    Điểm: {scoreLabel}
                  </span>
                )}
              </div>

              <p className="proposed-reason">{item.reason}</p>

              <div className="proposed-actions">
                <button
                  type="button"
                  className={isPinned ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                  aria-pressed={isPinned}
                  disabled={confirming}
                  onClick={() => {
                    togglePin(item.placeId);
                  }}
                >
                  {isPinned ? 'Đã ghim' : 'Ghim'}
                </button>
                <button
                  type="button"
                  className={isRemoved ? 'btn-danger btn-sm' : 'btn-secondary btn-sm'}
                  aria-pressed={isRemoved}
                  disabled={confirming}
                  onClick={() => {
                    toggleRemove(item.placeId);
                  }}
                >
                  {isRemoved ? 'Đã bỏ' : 'Bỏ'}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <div className="confirm-bar">
        <p className="confirm-summary" aria-live="polite">
          Giữ lại <strong>{keptCount}</strong> / {plan.proposedPlaces.length} địa điểm (Ghim:{' '}
          {pinnedIds.length}, Bỏ: {removedIds.length})
        </p>
        {keptCount === 0 && (
          <p className="field-error" role="alert">
            Cần giữ lại ít nhất 1 địa điểm để tạo lịch trình.
          </p>
        )}
        <button
          type="button"
          className="btn-primary"
          disabled={confirming || keptCount === 0}
          onClick={() => {
            onConfirm(pinnedIds, removedIds);
          }}
        >
          {confirming ? 'Đang tạo lịch trình...' : 'Xác nhận địa điểm'}
        </button>
        {error !== null && (
          <span className="field-error">
            Xác nhận chưa thành công. Xem thông báo ở đầu danh sách rồi thử lại.
          </span>
        )}
      </div>
    </section>
  );
}
