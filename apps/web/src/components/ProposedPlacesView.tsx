import {
  CheckCircleIcon,
  PushPinIcon,
  SparkleIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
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

function parseDayFrame(raw: string): {
  intro: string | null;
  steps: { time: string | null; text: string }[];
  note: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed.includes('→')) {
    return { intro: null, steps: [], note: trimmed };
  }

  let note: string | null = null;
  const partsRaw = trimmed.split(/\s*→\s*/);
  const lastPart = partsRaw[partsRaw.length - 1] ?? '';
  const trailingNoteMatch = /^(.+?\.)\s+(.+)$/.exec(lastPart);
  if (trailingNoteMatch?.[1] !== undefined && trailingNoteMatch[2] !== undefined) {
    partsRaw[partsRaw.length - 1] = trailingNoteMatch[1].replace(/\.$/, '').trim();
    note = trailingNoteMatch[2].trim();
  }

  let intro: string | null = null;
  const firstPart = partsRaw[0] ?? '';
  const introSplit = /^([^:]{6,}):\s*(.+)$/.exec(firstPart);
  if (introSplit?.[1] !== undefined && introSplit[2] !== undefined) {
    intro = introSplit[1].trim();
    partsRaw[0] = introSplit[2].trim();
  }

  const steps = partsRaw
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
    .map((segment) => {
      const timeMatch = /^(\d{1,2}:\d{2}(?:\s*[–-]\s*\d{1,2}:\d{2})?)\s+(.+)$/.exec(segment);
      if (timeMatch?.[1] !== undefined && timeMatch[2] !== undefined) {
        return { time: timeMatch[1].replace(/\s*-\s*/g, '–'), text: timeMatch[2].trim() };
      }
      return { time: null, text: segment };
    });

  return { intro, steps, note };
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
          <p className="warning-banner-title">
            <WarningCircleIcon size={18} weight="fill" aria-hidden="true" />
            <span>Cảnh báo giới hạn agent</span>
          </p>
          <ul>
            {plan.warnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {plan.dayFrame !== null &&
        plan.dayFrame !== '' &&
        (() => {
          const parsed = parseDayFrame(plan.dayFrame);
          return (
            <div className="day-frame-box" aria-label="Khung ngày gợi ý">
              <div className="day-frame-header">
                <span className="day-frame-icon" aria-hidden="true">
                  <SparkleIcon size={16} weight="duotone" aria-hidden="true" />
                </span>
                <div>
                  <strong className="day-frame-title">Khung ngày gợi ý</strong>
                  {parsed.intro !== null && <p className="day-frame-intro">{parsed.intro}</p>}
                </div>
              </div>
              {parsed.steps.length > 0 && (
                <ol className="day-frame-timeline">
                  {parsed.steps.map((step, index) => (
                    <li key={index} className="day-frame-step">
                      {step.time !== null && <span className="day-frame-time">{step.time}</span>}
                      <span className="day-frame-text">{step.text}</span>
                    </li>
                  ))}
                </ol>
              )}
              {parsed.note !== null && <p className="day-frame-note">{parsed.note}</p>}
            </div>
          );
        })()}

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
                  <PushPinIcon
                    size={14}
                    weight={isPinned ? 'fill' : 'regular'}
                    aria-hidden="true"
                  />
                  <span>{isPinned ? 'Đã ghim' : 'Ghim'}</span>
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
                  <XIcon size={14} weight="bold" aria-hidden="true" />
                  <span>{isRemoved ? 'Đã bỏ' : 'Bỏ'}</span>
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
          <CheckCircleIcon size={16} weight="bold" aria-hidden="true" />
          <span>{confirming ? 'Đang tạo lịch trình...' : 'Xác nhận địa điểm'}</span>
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
