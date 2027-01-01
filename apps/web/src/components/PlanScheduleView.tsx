import { WarningCircleIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { Group } from '../api/groups.js';
import {
  formatVnd,
  getPlaceDetail,
  type PlaceDetail,
  type PlaceSummary,
  searchPlaces,
} from '../api/places.js';
import type { Plan, PlanSchedule, PlanStop } from '../api/plans.js';
import { ApiProblemError } from '../api/problem.js';
import { ProblemBanner } from './ProblemBanner.js';
import { PlanReportList, StopReportButton } from './StopReports.js';

export interface PlanScheduleViewProps {
  plan: Plan;
  group: Group;
  placeMap: ReadonlyMap<string, PlaceDetail>;
  /** The dates of the trip. A draft with no schedule yet (manual mode) starts with these days. */
  tripDates: readonly string[];
  /** Called with the details of a place that the user adds, so that its menu can be shown. */
  onPlaceLoaded: (place: PlaceDetail) => void;
  savingDraft: boolean;
  savingFinal: boolean;
  validationError: unknown;
  onUpdateDraft: (schedule: PlanSchedule) => void;
  onSave: (schedule: PlanSchedule) => void;
  /** Editing together: another member saved `current` before the user's change `mine`. */
  conflict: { mine: PlanSchedule; current: Plan } | null;
  /** Sends a change of the saved schedule, from the revision that the user sees. */
  onGroupEdit: (schedule: PlanSchedule) => void;
  /** Drops the user's change and shows the other member's schedule. */
  onKeepTheirs: () => void;
  /** Sends the user's change again, from the other member's revision. */
  onRetryMine: () => void;
}

const MINUTES_PER_DAY = 24 * 60;
const SUGGESTED_GAP_MINUTES = 30;
const DEFAULT_STOP_DURATION_MINUTES = 60;
const EARLIEST_SUGGESTED_MINUTE = 6 * 60;

interface DragStopSource {
  dayIndex: number;
  stopIndex: number;
}

type DragOverTarget =
  { kind: 'stop'; dayIndex: number; stopIndex: number } | { kind: 'day'; dayIndex: number };

const STOP_DRAG_MIME = 'application/x-atp-stop';

function isStopTimeInvalid(arrive: string, leave: string): boolean {
  return arrive === '' || leave === '' || arrive === leave;
}

function isOvernightStop(arrive: string, leave: string): boolean {
  return arrive !== '' && leave !== '' && leave < arrive;
}

function parseClockMinutes(clock: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  if (match === null) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatClockMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(MINUTES_PER_DAY - 1, Math.round(totalMinutes)));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function stopDurationMinutes(stop: PlanStop): number {
  const start = parseClockMinutes(stop.arrive);
  const end = parseClockMinutes(stop.leave);
  if (start === null || end === null || start === end) return DEFAULT_STOP_DURATION_MINUTES;
  const duration = end > start ? end - start : MINUTES_PER_DAY - start + end;
  return Math.max(15, Math.min(duration, 12 * 60));
}

function suggestCrossDayTimes(
  moved: PlanStop,
  targetStops: readonly PlanStop[],
  insertIndex: number,
): { arrive: string; leave: string } {
  if (targetStops.length === 0) {
    return { arrive: moved.arrive, leave: moved.leave };
  }

  const duration = stopDurationMinutes(moved);
  const movedStart = parseClockMinutes(moved.arrive);
  const movedEnd = parseClockMinutes(moved.leave);
  const movedSameDay = movedStart !== null && movedEnd !== null && movedEnd > movedStart;

  const prevStop = insertIndex > 0 ? targetStops[insertIndex - 1] : undefined;
  const nextStop = insertIndex < targetStops.length ? targetStops[insertIndex] : undefined;

  const prevEnd =
    prevStop !== undefined && !isOvernightStop(prevStop.arrive, prevStop.leave)
      ? parseClockMinutes(prevStop.leave)
      : null;
  const nextStart = nextStop !== undefined ? parseClockMinutes(nextStop.arrive) : null;

  // Keep original time if it already fits cleanly between neighbours without overlap.
  if (movedSameDay) {
    const fitsAfterPrev = prevEnd === null || movedStart >= prevEnd + SUGGESTED_GAP_MINUTES;
    const fitsBeforeNext = nextStart === null || movedEnd + SUGGESTED_GAP_MINUTES <= nextStart;
    if (fitsAfterPrev && fitsBeforeNext) {
      return { arrive: moved.arrive, leave: moved.leave };
    }
  }

  // Appending after the last stop on the target day.
  if (prevEnd !== null && nextStart === null) {
    const suggestedStart = prevEnd + SUGGESTED_GAP_MINUTES;
    if (suggestedStart + duration < MINUTES_PER_DAY) {
      return {
        arrive: formatClockMinutes(suggestedStart),
        leave: formatClockMinutes(suggestedStart + duration),
      };
    }
  }

  // Inserting before the first stop on the target day.
  if (prevEnd === null && nextStart !== null) {
    const suggestedEnd = nextStart - SUGGESTED_GAP_MINUTES;
    const suggestedStart = suggestedEnd - duration;
    if (suggestedStart >= EARLIEST_SUGGESTED_MINUTE) {
      return {
        arrive: formatClockMinutes(suggestedStart),
        leave: formatClockMinutes(suggestedEnd),
      };
    }
  }

  // Inserting between two stops on the target day.
  if (prevEnd !== null && nextStart !== null) {
    const available = nextStart - prevEnd;
    if (available >= 45) {
      const gap = available >= duration + 2 * SUGGESTED_GAP_MINUTES ? SUGGESTED_GAP_MINUTES : 15;
      const suggestedStart = prevEnd + gap;
      const suggestedEnd = Math.min(suggestedStart + duration, nextStart - gap);
      if (suggestedEnd > suggestedStart) {
        return {
          arrive: formatClockMinutes(suggestedStart),
          leave: formatClockMinutes(suggestedEnd),
        };
      }
    }
  }

  return { arrive: moved.arrive, leave: moved.leave };
}

/**
 * Moves a stop within a day (swapping time slots to keep chronological order)
 * or across days (suggesting a non-overlapping time window on the target day).
 */
function moveScheduleStop(
  schedule: PlanSchedule,
  fromDayIndex: number,
  fromStopIndex: number,
  toDayIndex: number,
  toStopIndex: number,
): PlanSchedule {
  const fromDay = schedule.days[fromDayIndex];
  const toDay = schedule.days[toDayIndex];
  if (fromDay === undefined || toDay === undefined) return schedule;
  const moved = fromDay.stops[fromStopIndex];
  if (moved === undefined) return schedule;

  if (fromDayIndex === toDayIndex) {
    const clampedTarget = Math.max(0, Math.min(toStopIndex, fromDay.stops.length - 1));
    if (clampedTarget === fromStopIndex) return schedule;
    const reordered = [...fromDay.stops];
    reordered.splice(fromStopIndex, 1);
    reordered.splice(clampedTarget, 0, moved);
    // Preserve each position's original time slot so the day stays in order.
    const timedStops = reordered.map((stop, idx) => {
      const slot = fromDay.stops[idx];
      if (slot === undefined) return stop;
      return { ...stop, arrive: slot.arrive, leave: slot.leave };
    });
    return {
      days: schedule.days.map((day, dIdx) =>
        dIdx === fromDayIndex ? { ...day, stops: timedStops } : day,
      ),
    };
  }

  const clampedInsert = Math.max(0, Math.min(toStopIndex, toDay.stops.length));
  const suggestedTime = suggestCrossDayTimes(moved, toDay.stops, clampedInsert);
  const movedWithTime: PlanStop = {
    ...moved,
    arrive: suggestedTime.arrive,
    leave: suggestedTime.leave,
  };
  return {
    days: schedule.days.map((day, dIdx) => {
      if (dIdx === fromDayIndex) {
        return { ...day, stops: day.stops.filter((_, sIdx) => sIdx !== fromStopIndex) };
      }
      if (dIdx === toDayIndex) {
        const nextStops = [...day.stops];
        nextStops.splice(clampedInsert, 0, movedWithTime);
        return { ...day, stops: nextStops };
      }
      return day;
    }),
  };
}

function readDragSource(
  dataTransfer: DataTransfer | null | undefined,
  fallback: DragStopSource | null,
): DragStopSource | null {
  if (dataTransfer !== null && dataTransfer !== undefined) {
    const raw = dataTransfer.getData(STOP_DRAG_MIME) || dataTransfer.getData('text/plain');
    if (raw !== '') {
      try {
        const parsed = JSON.parse(raw) as Partial<DragStopSource>;
        if (typeof parsed.dayIndex === 'number' && typeof parsed.stopIndex === 'number') {
          return { dayIndex: parsed.dayIndex, stopIndex: parsed.stopIndex };
        }
      } catch {
        const parts = raw.split(':');
        if (parts.length === 2) {
          const dayIndex = Number(parts[0]);
          const stopIndex = Number(parts[1]);
          if (Number.isInteger(dayIndex) && Number.isInteger(stopIndex)) {
            return { dayIndex, stopIndex };
          }
        }
      }
    }
  }
  return fallback;
}

const VALIDATOR_RULE_LABELS: Readonly<Record<string, string>> = {
  V1: 'Địa điểm & thực đơn',
  V2: 'Giờ mở cửa',
  V3: 'Thời gian di chuyển',
  V4: 'Ngân sách & mức trần',
  V5: 'Thời tiết',
};

function formatIsoDateVi(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2] ?? ''}/${parts[1] ?? ''}/${parts[0] ?? ''}`;
}

function humanizeValidatorMessage(raw: string): string {
  const cleaned = raw
    .replace(/\s+at\s+days\[\d+\]\.stops\[\d+\](?:\.[a-zA-Z0-9_]+)?\.?$/, '')
    .replace(/\s*\(days\[\d+\]\.stops\[\d+\](?:\.[a-zA-Z0-9_]+)?\)\.?$/, '')
    .trim();

  const closedMatch =
    /^(.+?)\s+is not open from\s+(\d{2}:\d{2})\s+to\s+(\d{2}:\d{2})\s+on\s+(\d{4}-\d{2}-\d{2})$/i.exec(
      cleaned,
    );
  if (
    closedMatch?.[2] !== undefined &&
    closedMatch[3] !== undefined &&
    closedMatch[4] !== undefined
  ) {
    return `Địa điểm không mở cửa trong khung giờ ${closedMatch[2]}–${closedMatch[3]} ngày ${formatIsoDateVi(closedMatch[4])}. Hãy điều chỉnh lại giờ ghé.`;
  }

  const travelMatch =
    /^The trip from\s+(.+?)\s+to\s+(.+?)\s+needs\s+(\d+)\s+minutes?\s+by\s+(\w+),\s+but the gap is\s+(-?\d+)\s+minutes?$/i.exec(
      cleaned,
    );
  if (
    travelMatch?.[1] !== undefined &&
    travelMatch[2] !== undefined &&
    travelMatch[3] !== undefined &&
    travelMatch[5] !== undefined
  ) {
    const needed = Number(travelMatch[3]);
    const gap = Number(travelMatch[5]);
    if (gap < 0) {
      return `Giờ đến đang bị chồng lấn ${String(Math.abs(gap))} phút so với điểm dừng trước (${travelMatch[1]}). Cần ít nhất ${String(needed)} phút để di chuyển.`;
    }
    return `Khoảng trống giữa ${travelMatch[1]} và ${travelMatch[2]} chỉ có ${String(gap)} phút, chưa đủ ${String(needed)} phút di chuyển.`;
  }

  const capMatch =
    /^(.+?)\s+spends\s+(\d+)\s+VND,\s+above\s+(?:the\s+)?(?:spending\s+)?cap\s+(\d+)\s+VND$/i.exec(
      cleaned,
    );
  if (capMatch?.[1] !== undefined && capMatch[2] !== undefined && capMatch[3] !== undefined) {
    return `Chi phí dự kiến (${formatVnd(Number(capMatch[2]))}) vượt mức trần ${formatVnd(Number(capMatch[3]))}.`;
  }

  const rainMatch = /^(.+?)\s+is outdoor during rain\s*\((\d+)%\s*chance\)/i.exec(cleaned);
  if (rainMatch?.[2] !== undefined) {
    return `Điểm dừng ngoài trời rơi vào khung giờ dự báo mưa (${rainMatch[2]}%). Hãy đổi sang địa điểm trong nhà hoặc khung giờ khác.`;
  }

  return cleaned;
}

function parseRuleAndStopLabel(
  parameter: string,
  detail: string,
  schedule: PlanSchedule,
  placeMap: ReadonlyMap<string, PlaceDetail>,
): { rule: string | null; ruleLabel: string | null; stopLabel: string; message: string } {
  const ruleMatch = /^(V[1-5]):\s*(.*)$/.exec(detail);
  const rule = ruleMatch?.[1] ?? null;
  const ruleLabel = rule !== null ? (VALIDATOR_RULE_LABELS[rule] ?? null) : null;
  const message = humanizeValidatorMessage(ruleMatch?.[2] ?? detail);

  const pathMatch = /^days\[(\d+)\]\.stops\[(\d+)\]/.exec(parameter);
  if (pathMatch !== null) {
    const dayIndex = Number(pathMatch[1]);
    const stopIndex = Number(pathMatch[2]);
    const stop = schedule.days[dayIndex]?.stops[stopIndex];
    const placeName = stop ? (placeMap.get(stop.placeId)?.name ?? stop.placeId) : null;
    const stopLabel = placeName
      ? `Ngày ${dayIndex + 1}, Điểm dừng #${stopIndex + 1} (${placeName})`
      : `Ngày ${dayIndex + 1}, Điểm dừng #${stopIndex + 1}`;
    return { rule, ruleLabel, stopLabel, message };
  }

  const friendlyParam =
    parameter === 'budget' || parameter === 'cost'
      ? 'Chi tiêu toàn lịch trình'
      : parameter === 'schedule'
        ? 'Toàn bộ lịch trình'
        : parameter;
  return { rule, ruleLabel, stopLabel: friendlyParam, message };
}

export function PlanScheduleView({
  plan,
  group,
  placeMap,
  tripDates,
  onPlaceLoaded,
  savingDraft,
  savingFinal,
  validationError,
  onUpdateDraft,
  onSave,
  conflict,
  onGroupEdit,
  onKeepTheirs,
  onRetryMine,
}: PlanScheduleViewProps) {
  const [draftSchedule, setDraftSchedule] = useState<PlanSchedule>(
    () => plan.schedule ?? { days: tripDates.map((date) => ({ date, stops: [] })) },
  );
  const [selectedMemberByStop, setSelectedMemberByStop] = useState<Record<string, string>>({});
  const [selectedItemByStop, setSelectedItemByStop] = useState<Record<string, string>>({});

  const isSaved = plan.status === 'saved';
  const [groupEditing, setGroupEditing] = useState(false);
  const [reportsVersion, setReportsVersion] = useState(0);
  const [dragSource, setDragSource] = useState<DragStopSource | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<DragOverTarget | null>(null);
  const [reorderAnnouncement, setReorderAnnouncement] = useState('');
  /** True while the user can change stops: a private draft, or a saved plan in group edit. */
  const editing = !isSaved || groupEditing;
  const canReorder = editing && !savingDraft && !savingFinal;
  const totalStops = draftSchedule.days.reduce((sum, day) => sum + day.stops.length, 0);
  const isDirty = plan.schedule === null ? totalStops > 0 : draftSchedule !== plan.schedule;
  const hasAnyInvalidTime = draftSchedule.days.some((day) =>
    day.stops.some((stop) => isStopTimeInvalid(stop.arrive, stop.leave)),
  );
  const errorRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (conflict !== null) conflictRef.current?.focus();
  }, [conflict]);
  useEffect(() => {
    if (validationError !== null && validationError !== undefined) errorRef.current?.focus();
  }, [validationError]);

  const memberNameById = new Map<string, string>();
  const memberCapById = new Map<string, number | null>();
  let lowestCapVnd: number | null = null;
  for (const member of group.members) {
    memberNameById.set(member.userId, member.displayName);
    memberCapById.set(member.userId, member.spendingCapVnd);
    if (member.spendingCapVnd !== null) {
      lowestCapVnd = Math.min(lowestCapVnd ?? member.spendingCapVnd, member.spendingCapVnd);
    }
  }
  const savedOverCapMembers =
    isSaved && !isDirty && plan.cost !== null
      ? plan.cost.perMember.flatMap((entry) => {
          const cap = memberCapById.get(entry.memberId) ?? null;
          if (cap === null || entry.totalVnd <= cap) return [];
          return [
            {
              memberId: entry.memberId,
              name: memberNameById.get(entry.memberId) ?? entry.memberId,
              totalVnd: entry.totalVnd,
              capVnd: cap,
            },
          ];
        })
      : [];

  function updateStopTime(
    dayIndex: number,
    stopIndex: number,
    field: 'arrive' | 'leave',
    value: string,
  ) {
    setDraftSchedule((prev) => ({
      days: prev.days.map((day, dIdx) =>
        dIdx !== dayIndex
          ? day
          : {
              ...day,
              stops: day.stops.map((stop, sIdx) =>
                sIdx !== stopIndex ? stop : { ...stop, [field]: value },
              ),
            },
      ),
    }));
  }

  function addStop(dayIndex: number, stop: PlanStop) {
    setDraftSchedule((prev) => ({
      days: prev.days.map((day, dIdx) =>
        dIdx !== dayIndex
          ? day
          : {
              ...day,
              stops: [...day.stops, stop].sort((a, b) => a.arrive.localeCompare(b.arrive)),
            },
      ),
    }));
  }

  function removeStop(dayIndex: number, stopIndex: number) {
    if (totalStops <= 1) return;
    setDraftSchedule((prev) => ({
      days: prev.days.map((day, dIdx) =>
        dIdx !== dayIndex
          ? day
          : { ...day, stops: day.stops.filter((_, sIdx) => sIdx !== stopIndex) },
      ),
    }));
  }

  function moveStop(
    fromDayIndex: number,
    fromStopIndex: number,
    toDayIndex: number,
    toStopIndex: number,
  ) {
    const moved = draftSchedule.days[fromDayIndex]?.stops[fromStopIndex];
    if (moved === undefined) return;
    const nextSchedule = moveScheduleStop(
      draftSchedule,
      fromDayIndex,
      fromStopIndex,
      toDayIndex,
      toStopIndex,
    );
    if (nextSchedule === draftSchedule) return;
    setDraftSchedule(nextSchedule);
    const placeName = placeMap.get(moved.placeId)?.name ?? moved.placeId;
    if (fromDayIndex === toDayIndex) {
      const targetPos = Math.max(
        0,
        Math.min(toStopIndex, (draftSchedule.days[fromDayIndex]?.stops.length ?? 1) - 1),
      );
      setReorderAnnouncement(
        `Đã chuyển ${placeName} sang vị trí #${String(targetPos + 1)} của Ngày ${String(toDayIndex + 1)}.`,
      );
    } else {
      setReorderAnnouncement(`Đã chuyển ${placeName} sang Ngày ${String(toDayIndex + 1)}.`);
    }
  }

  function addItemToStop(dayIndex: number, stopIndex: number, stopKey: string) {
    const placeId = draftSchedule.days[dayIndex]?.stops[stopIndex]?.placeId;
    if (placeId === undefined) return;
    const place = placeMap.get(placeId);
    const defaultMemberId = group.members[0]?.userId ?? '';
    const memberId = selectedMemberByStop[stopKey] ?? defaultMemberId;
    const defaultItemId = place?.menu[0]?.itemId ?? '';
    const itemId = selectedItemByStop[stopKey] ?? defaultItemId;
    if (memberId === '' || itemId === '') return;

    setDraftSchedule((prev) => ({
      days: prev.days.map((day, dIdx) =>
        dIdx !== dayIndex
          ? day
          : {
              ...day,
              stops: day.stops.map((stop, sIdx) =>
                sIdx !== stopIndex
                  ? stop
                  : { ...stop, items: [...stop.items, { memberId, itemId }] },
              ),
            },
      ),
    }));
  }

  function removeItemFromStop(dayIndex: number, stopIndex: number, itemIndex: number) {
    setDraftSchedule((prev) => ({
      days: prev.days.map((day, dIdx) =>
        dIdx !== dayIndex
          ? day
          : {
              ...day,
              stops: day.stops.map((stop, sIdx) =>
                sIdx !== stopIndex
                  ? stop
                  : { ...stop, items: stop.items.filter((_, iIdx) => iIdx !== itemIndex) },
              ),
            },
      ),
    }));
  }

  const isPlanInvalid =
    validationError instanceof ApiProblemError && validationError.kind === 'planInvalid';

  return (
    <section className="card planner-step" aria-labelledby="schedule-heading">
      <div className="step-header">
        <div>
          <h2 id="schedule-heading" tabIndex={-1}>
            Bước 3: {isSaved ? 'Lịch trình đã lưu' : 'Lịch trình dự kiến & Chỉnh sửa'}
          </h2>
          {plan.mode === 'manual' && (
            <p className="muted-note">
              Lịch trình tự lập: bạn tự chọn địa điểm và giờ. Khi Save, hệ thống kiểm tra cùng các
              quy tắc V1–V5 như lịch trình của agent.
            </p>
          )}
          {isSaved ? (
            <p className="muted-note">
              Đã chia sẻ với tất cả thành viên nhóm {plan.savedAt ? `(${plan.savedAt})` : ''}. Bản #
              {plan.revision}, sửa lần cuối bởi{' '}
              {memberNameById.get(plan.updatedBy) ?? plan.updatedBy}. Mọi thành viên đều sửa được.
            </p>
          ) : (
            <p className="muted-note">
              Bản nháp riêng tư — thành viên khác chỉ thấy lịch trình sau khi bạn bấm{' '}
              <strong>Save</strong>.
            </p>
          )}
        </div>
        <span className={`badge ${isSaved ? 'badge-saved' : 'badge-private'}`}>
          {isSaved ? 'Đã Save · Công khai nhóm' : 'Bản nháp riêng tư'}
        </span>
      </div>

      {conflict !== null && (
        <div
          ref={conflictRef}
          tabIndex={-1}
          role="alert"
          className="warning-banner-red edit-conflict-banner"
        >
          <p className="warning-banner-title">
            {memberNameById.get(conflict.current.updatedBy) ?? conflict.current.updatedBy} đã sửa
            lịch trình này trước bạn (bản #{conflict.current.revision}).
          </p>
          <p>Thay đổi của bạn chưa được lưu. Bản mới của nhóm:</p>
          <ul>
            {(conflict.current.schedule?.days ?? []).map((day, dayIndex) => (
              <li key={day.date}>
                Ngày {dayIndex + 1} ({day.date}):{' '}
                {day.stops.length === 0
                  ? 'không có điểm dừng'
                  : day.stops
                      .map(
                        (stop) =>
                          `${placeMap.get(stop.placeId)?.name ?? stop.placeId} ${stop.arrive}–${stop.leave}${isOvernightStop(stop.arrive, stop.leave) ? ' (+1 ngày)' : ''}`,
                      )
                      .join(', ')}
              </li>
            ))}
          </ul>
          <p>Bạn chọn một trong hai cách:</p>
          <div className="form-actions">
            <button type="button" className="btn-secondary" onClick={onKeepTheirs}>
              Xem bản mới của nhóm
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={savingDraft || savingFinal}
              onClick={onRetryMine}
            >
              Lưu lại thay đổi của tôi lên bản mới
            </button>
          </div>
        </div>
      )}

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

      {savedOverCapMembers.length > 0 && (
        <div role="alert" className="warning-banner-red">
          <p className="warning-banner-title">
            Cảnh báo vượt mức trần chi tiêu mới trên lịch trình đã lưu
          </p>
          <p>
            Lịch trình vẫn giữ trạng thái <strong>Đã Save</strong>, nhưng chi phí của thành viên sau
            hiện cao hơn mức trần cá nhân mới:
          </p>
          <ul>
            {savedOverCapMembers.map((member) => (
              <li key={member.memberId}>
                <strong>{member.name}</strong>: {formatVnd(member.totalVnd)} (mức trần mới:{' '}
                {formatVnd(member.capVnd)})
              </li>
            ))}
          </ul>
        </div>
      )}

      {isPlanInvalid && (
        <div ref={errorRef} tabIndex={-1} role="alert" className="validator-error-box">
          <p className="validator-error-title">
            <WarningCircleIcon size={18} weight="fill" aria-hidden="true" />
            <span>Lịch trình chưa hợp lệ theo bộ kiểm tra (Validator V1–V5)</span>
          </p>
          <p className="validator-error-subtitle">
            Cần chỉnh lại các điểm dưới đây trước khi lưu lịch trình cho nhóm:
          </p>
          <ul className="validator-error-list">
            {(validationError.problem.errors ?? []).map((entry, idx) => {
              const parsed = parseRuleAndStopLabel(
                entry.parameter,
                entry.detail,
                draftSchedule,
                placeMap,
              );
              return (
                <li key={`${entry.parameter}-${String(idx)}`} className="validator-error-item">
                  <div className="validator-error-item-head">
                    {parsed.rule !== null && (
                      <span className="badge badge-rule">{parsed.rule}</span>
                    )}
                    {parsed.ruleLabel !== null && (
                      <span className="validator-rule-label">{parsed.ruleLabel}</span>
                    )}
                    <strong>{parsed.stopLabel}</strong>
                  </div>
                  <p className="validator-error-message">{parsed.message}</p>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!isPlanInvalid && validationError !== null && validationError !== undefined && (
        <div ref={errorRef} tabIndex={-1}>
          <ProblemBanner error={validationError} />
        </div>
      )}

      <div className="cost-summary-card" aria-label="Chi tiêu dự kiến">
        <h3>Chi tiêu dự kiến</h3>
        {isDirty && (
          <p className="muted-note" role="status">
            {isSaved
              ? 'Chi phí đang hiển thị theo bản đã lưu. Bấm Lưu thay đổi cho nhóm để kiểm tra và tính lại.'
              : 'Chi phí đang hiển thị theo bản nháp gần nhất. Bấm Cập nhật bản nháp để tính lại trước khi Save.'}
          </p>
        )}
        {plan.cost === null && plan.schedule === null ? (
          <p className="muted-note">
            Chưa có điểm dừng nào. Thêm điểm dừng, rồi bấm Cập nhật bản nháp để tính chi tiêu.
          </p>
        ) : plan.cost === null ? (
          <p className="muted-note">
            Chưa thể tính chi tiêu vì có tham chiếu địa điểm hoặc món chưa hợp lệ.
          </p>
        ) : (
          <>
            <p className="cost-total">
              Tổng cả nhóm: <strong>{formatVnd(plan.cost.totalVnd)}</strong>
              {group.budgetVnd !== null && (
                <span className="muted-note"> / Ngân sách nhóm: {formatVnd(group.budgetVnd)}</span>
              )}
            </p>
            {editing && lowestCapVnd !== null && (
              <p className="muted-note">
                Mức trần áp dụng cho mỗi người: {formatVnd(lowestCapVnd)}
              </p>
            )}
            <ul className="cost-member-list">
              {plan.cost.perMember.map((entry) => {
                const name = memberNameById.get(entry.memberId) ?? entry.memberId;
                const cap = memberCapById.get(entry.memberId) ?? null;
                const overCap =
                  !isDirty &&
                  (editing
                    ? lowestCapVnd !== null && entry.totalVnd > lowestCapVnd
                    : cap !== null && entry.totalVnd > cap);
                return (
                  <li key={entry.memberId} className={overCap ? 'over-cap-item' : ''}>
                    <span>{name}</span>: <strong>{formatVnd(entry.totalVnd)}</strong>
                    {cap !== null && (
                      <span className="muted-note"> (mức trần: {formatVnd(cap)})</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      <fieldset className="schedule-days plain-fieldset" disabled={savingDraft || savingFinal}>
        <legend className="sr-only">Các ngày và điểm dừng</legend>
        {editing && totalStops > 0 && (
          <p className="muted-note">
            Mẹo: kéo thả thẻ điểm dừng để đổi thứ tự trong ngày hoặc kéo sang ngày khác, hoặc dùng
            nút lên/xuống và ô chọn ngày trên từng thẻ.
          </p>
        )}
        <p className="sr-only" aria-live="polite">
          {reorderAnnouncement}
        </p>
        {draftSchedule.days.map((day, dayIndex) => {
          const isDayDropTarget =
            dragOverTarget?.kind === 'day' && dragOverTarget.dayIndex === dayIndex;
          return (
            <div
              key={day.date}
              className={`schedule-day${isDayDropTarget ? ' is-drag-over' : ''}`}
              data-day-index={dayIndex}
              onDragOver={
                canReorder
                  ? (e) => {
                      e.preventDefault();
                      const dt = e.dataTransfer as DataTransfer | null | undefined;
                      if (dt !== null && dt !== undefined) dt.dropEffect = 'move';
                      setDragOverTarget((prev) =>
                        prev?.kind === 'day' && prev.dayIndex === dayIndex
                          ? prev
                          : { kind: 'day', dayIndex },
                      );
                    }
                  : undefined
              }
              onDragLeave={
                canReorder
                  ? (e) => {
                      const related = e.relatedTarget;
                      if (related instanceof Node && e.currentTarget.contains(related)) return;
                      setDragOverTarget((prev) =>
                        prev?.kind === 'day' && prev.dayIndex === dayIndex ? null : prev,
                      );
                    }
                  : undefined
              }
              onDrop={
                canReorder
                  ? (e) => {
                      e.preventDefault();
                      const source = readDragSource(e.dataTransfer, dragSource);
                      setDragSource(null);
                      setDragOverTarget(null);
                      if (source === null) return;
                      moveStop(source.dayIndex, source.stopIndex, dayIndex, day.stops.length);
                    }
                  : undefined
              }
            >
              <h3>
                Ngày {dayIndex + 1} · {day.date}
              </h3>
              {day.stops.length === 0 ? (
                <p className={`muted-note${editing ? ' schedule-day-dropzone' : ''}`}>
                  {editing
                    ? 'Không có điểm dừng trong ngày này. Kéo thẻ điểm dừng vào đây để chuyển sang ngày này.'
                    : 'Không có điểm dừng trong ngày này.'}
                </p>
              ) : (
                <div className="stop-list">
                  {day.stops.map((stop, stopIndex) => {
                    const stopKey = `${day.date}-${stop.placeId}-${String(stopIndex)}`;
                    const place = placeMap.get(stop.placeId);
                    const placeName = place?.name ?? stop.placeId;
                    const stopCost = plan.cost?.stops.find(
                      (s) => s.dayIndex === dayIndex && s.stopIndex === stopIndex,
                    );
                    const menuItems = place?.menu ?? [];
                    const currentMemberId =
                      selectedMemberByStop[stopKey] ?? group.members[0]?.userId ?? '';
                    const currentItemId = selectedItemByStop[stopKey] ?? menuItems[0]?.itemId ?? '';
                    const isDragging =
                      dragSource?.dayIndex === dayIndex && dragSource.stopIndex === stopIndex;
                    const isStopDropTarget =
                      dragOverTarget?.kind === 'stop' &&
                      dragOverTarget.dayIndex === dayIndex &&
                      dragOverTarget.stopIndex === stopIndex;

                    return (
                      <article
                        key={stopKey}
                        className={`stop-card${canReorder ? ' is-draggable' : ''}${isDragging ? ' is-dragging' : ''}${isStopDropTarget ? ' is-drag-over' : ''}`}
                        draggable={canReorder}
                        onDragStart={
                          canReorder
                            ? (e) => {
                                const payload = { dayIndex, stopIndex };
                                setDragSource(payload);
                                const dt = e.dataTransfer as DataTransfer | null | undefined;
                                if (dt !== null && dt !== undefined) {
                                  dt.effectAllowed = 'move';
                                  dt.setData(STOP_DRAG_MIME, JSON.stringify(payload));
                                  dt.setData(
                                    'text/plain',
                                    `${String(dayIndex)}:${String(stopIndex)}`,
                                  );
                                }
                              }
                            : undefined
                        }
                        onDragOver={
                          canReorder
                            ? (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const dt = e.dataTransfer as DataTransfer | null | undefined;
                                if (dt !== null && dt !== undefined) dt.dropEffect = 'move';
                                setDragOverTarget((prev) =>
                                  prev?.kind === 'stop' &&
                                  prev.dayIndex === dayIndex &&
                                  prev.stopIndex === stopIndex
                                    ? prev
                                    : { kind: 'stop', dayIndex, stopIndex },
                                );
                              }
                            : undefined
                        }
                        onDrop={
                          canReorder
                            ? (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const source = readDragSource(e.dataTransfer, dragSource);
                                setDragSource(null);
                                setDragOverTarget(null);
                                if (source === null) return;
                                moveStop(source.dayIndex, source.stopIndex, dayIndex, stopIndex);
                              }
                            : undefined
                        }
                        onDragEnd={
                          canReorder
                            ? () => {
                                setDragSource(null);
                                setDragOverTarget(null);
                              }
                            : undefined
                        }
                      >
                        <div className="stop-card-header">
                          <div className="stop-card-title-row">
                            {editing && (
                              <span
                                className="drag-handle"
                                aria-hidden="true"
                                title="Kéo để đổi thứ tự hoặc chuyển ngày"
                              >
                                ⋮⋮
                              </span>
                            )}
                            <div>
                              <h4>
                                #{stopIndex + 1} · {placeName}
                              </h4>
                              {place !== undefined && (
                                <p className="place-meta">
                                  {place.typeName} · {place.districtName}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="stop-header-right">
                            {plan.pinnedPlaceIds.includes(stop.placeId) && (
                              <span className="badge">Đã ghim</span>
                            )}
                            {!isDirty && stopCost !== undefined && (
                              <span className="badge badge-muted">
                                Chi phí điểm dừng: {formatVnd(stopCost.totalVnd)}
                              </span>
                            )}
                            {editing && (
                              <div className="stop-reorder-controls">
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  disabled={stopIndex === 0}
                                  aria-label={`Di chuyển ${placeName} lên`}
                                  title="Di chuyển lên"
                                  onClick={() => {
                                    moveStop(dayIndex, stopIndex, dayIndex, stopIndex - 1);
                                  }}
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  disabled={stopIndex === day.stops.length - 1}
                                  aria-label={`Di chuyển ${placeName} xuống`}
                                  title="Di chuyển xuống"
                                  onClick={() => {
                                    moveStop(dayIndex, stopIndex, dayIndex, stopIndex + 1);
                                  }}
                                >
                                  ↓
                                </button>
                                {draftSchedule.days.length > 1 && (
                                  <select
                                    className="stop-day-select"
                                    aria-label={`Chuyển ngày cho ${placeName} #${String(stopIndex + 1)}`}
                                    value={dayIndex}
                                    onChange={(e) => {
                                      const nextDayIndex = Number(e.target.value);
                                      const targetLen =
                                        draftSchedule.days[nextDayIndex]?.stops.length ?? 0;
                                      moveStop(dayIndex, stopIndex, nextDayIndex, targetLen);
                                    }}
                                  >
                                    {draftSchedule.days.map((d, dIdx) => (
                                      <option key={d.date} value={dIdx}>
                                        Ngày {dIdx + 1}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            )}
                            {editing && (
                              <button
                                type="button"
                                className="btn-danger btn-sm"
                                disabled={totalStops <= 1}
                                title={
                                  totalStops <= 1
                                    ? 'Lịch trình phải có ít nhất 1 điểm dừng'
                                    : 'Bỏ điểm dừng này'
                                }
                                onClick={() => {
                                  removeStop(dayIndex, stopIndex);
                                }}
                              >
                                Bỏ điểm
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="stop-time-row">
                          {!editing ? (
                            <p className="stop-time-readonly">
                              Giờ: <strong>{stop.arrive}</strong> – <strong>{stop.leave}</strong>
                              {isOvernightStop(stop.arrive, stop.leave) && (
                                <span className="muted-note"> (+1 ngày)</span>
                              )}
                            </p>
                          ) : (
                            <>
                              <label className="field-inline">
                                <span>Giờ đến</span>
                                <input
                                  type="time"
                                  aria-label={`Giờ đến ${place?.name ?? stop.placeId} #${String(stopIndex + 1)}`}
                                  value={stop.arrive}
                                  onChange={(e) => {
                                    updateStopTime(dayIndex, stopIndex, 'arrive', e.target.value);
                                  }}
                                />
                              </label>
                              <label className="field-inline">
                                <span>Giờ đi</span>
                                <input
                                  type="time"
                                  aria-label={`Giờ đi ${place?.name ?? stop.placeId} #${String(stopIndex + 1)}`}
                                  value={stop.leave}
                                  onChange={(e) => {
                                    updateStopTime(dayIndex, stopIndex, 'leave', e.target.value);
                                  }}
                                />
                              </label>
                              {isOvernightStop(stop.arrive, stop.leave) && (
                                <span className="muted-note">(+1 ngày)</span>
                              )}
                            </>
                          )}
                        </div>
                        {editing && isStopTimeInvalid(stop.arrive, stop.leave) && (
                          <p className="field-error" role="alert">
                            Giờ đến và giờ đi phải khác nhau và không được để trống.
                          </p>
                        )}

                        <div className="stop-items-section">
                          <p className="stop-items-title">Món đã chọn:</p>
                          {stop.items.length === 0 ? (
                            <p className="muted-note">Chưa chọn món nào tại điểm này.</p>
                          ) : (
                            <ul className="stop-items-list">
                              {stop.items.map((item, itemIndex) => {
                                const memberName =
                                  memberNameById.get(item.memberId) ?? item.memberId;
                                const menuEntry = menuItems.find((m) => m.itemId === item.itemId);
                                return (
                                  <li
                                    key={`${item.memberId}-${item.itemId}-${String(itemIndex)}`}
                                    className="stop-item-row"
                                  >
                                    <span>
                                      <strong>{memberName}</strong>:{' '}
                                      {menuEntry ? menuEntry.name : item.itemId}
                                      {menuEntry !== undefined &&
                                        ` (${formatVnd(menuEntry.priceVnd)})`}
                                    </span>
                                    {editing && (
                                      <button
                                        type="button"
                                        className="btn-link-danger"
                                        onClick={() => {
                                          removeItemFromStop(dayIndex, stopIndex, itemIndex);
                                        }}
                                      >
                                        Xóa món
                                      </button>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}

                          {editing && menuItems.length > 0 && (
                            <div className="add-item-row">
                              <select
                                aria-label={`Chọn thành viên thêm món tại ${place?.name ?? stop.placeId}`}
                                value={currentMemberId}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setSelectedMemberByStop((prev) => ({ ...prev, [stopKey]: val }));
                                }}
                              >
                                {group.members.map((m) => (
                                  <option key={m.userId} value={m.userId}>
                                    {m.displayName}
                                  </option>
                                ))}
                              </select>
                              <select
                                aria-label={`Chọn món tại ${place?.name ?? stop.placeId}`}
                                value={currentItemId}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setSelectedItemByStop((prev) => ({ ...prev, [stopKey]: val }));
                                }}
                              >
                                {menuItems.map((m) => (
                                  <option key={m.itemId} value={m.itemId}>
                                    {m.name} ({formatVnd(m.priceVnd)})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                onClick={() => {
                                  addItemToStop(dayIndex, stopIndex, stopKey);
                                }}
                              >
                                Thêm món
                              </button>
                            </div>
                          )}
                          {/* The indexes name a stop of the stored schedule, so only without changes. */}
                          {!isDirty && plan.schedule !== null && (
                            <StopReportButton
                              planId={plan.id}
                              dayIndex={dayIndex}
                              stopIndex={stopIndex}
                              placeName={place?.name ?? stop.placeId}
                              onReported={() => {
                                setReportsVersion((version) => version + 1);
                              }}
                            />
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </fieldset>

      <PlanReportList
        planId={plan.id}
        version={reportsVersion}
        memberNameById={memberNameById}
        placeMap={placeMap}
      />

      {editing && draftSchedule.days.length > 0 && (
        <AddStopForm
          days={draftSchedule.days.map((day) => day.date)}
          disabled={savingDraft || savingFinal}
          onAdd={(dayIndex, stop, place) => {
            if (place !== null) onPlaceLoaded(place);
            addStop(dayIndex, stop);
          }}
        />
      )}

      {isSaved && !groupEditing && (
        <div className="confirm-bar">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setGroupEditing(true);
            }}
          >
            Sửa lịch trình cùng nhóm
          </button>
        </div>
      )}

      {isSaved && groupEditing && (
        <div className="confirm-bar">
          <button
            type="button"
            className="btn-secondary"
            disabled={savingDraft}
            onClick={() => {
              setDraftSchedule(plan.schedule ?? { days: [] });
              setGroupEditing(false);
            }}
          >
            Hủy thay đổi
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={savingDraft || hasAnyInvalidTime || totalStops === 0 || conflict !== null}
            onClick={() => {
              onGroupEdit(draftSchedule);
            }}
          >
            {savingDraft ? 'Đang kiểm tra & lưu...' : 'Lưu thay đổi cho nhóm'}
          </button>
        </div>
      )}

      {!isSaved && (
        <div className="confirm-bar">
          <button
            type="button"
            className="btn-secondary"
            disabled={savingDraft || savingFinal || hasAnyInvalidTime || totalStops === 0}
            onClick={() => {
              onUpdateDraft(draftSchedule);
            }}
          >
            {savingDraft ? 'Đang cập nhật...' : 'Cập nhật bản nháp'}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={savingDraft || savingFinal || hasAnyInvalidTime || totalStops === 0}
            onClick={() => {
              onSave(draftSchedule);
            }}
          >
            {savingFinal ? 'Đang kiểm tra & Save...' : 'Save'}
          </button>
        </div>
      )}
    </section>
  );
}

interface AddStopFormProps {
  days: readonly string[];
  disabled: boolean;
  onAdd: (dayIndex: number, stop: PlanStop, place: PlaceDetail | null) => void;
}

/** Finds a place by name and adds it as a stop. The server checks the stop at Save (V1–V5). */
function AddStopForm({ days, disabled, onAdd }: AddStopFormProps) {
  const [dayIndex, setDayIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceSummary[] | null>(null);
  const [placeId, setPlaceId] = useState('');
  const [arrive, setArrive] = useState('09:00');
  const [leave, setLeave] = useState('10:00');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function handleSearch() {
    setSearching(true);
    setError(null);
    try {
      const page = await searchPlaces({ q: query, limit: 20 });
      setResults(page.items);
      setPlaceId(page.items[0]?.id ?? '');
    } catch (err) {
      setError(err);
    } finally {
      setSearching(false);
    }
  }

  const timeInvalid = isStopTimeInvalid(arrive, leave);
  const overnight = isOvernightStop(arrive, leave);

  async function handleAdd() {
    if (placeId === '' || timeInvalid) return;
    // Without the details, the stop is still added. Only its menu is missing until a reload.
    const place = await getPlaceDetail(placeId).catch(() => null);
    onAdd(dayIndex, { placeId, arrive, leave, items: [] }, place);
  }

  return (
    <fieldset className="add-stop-form plain-fieldset" disabled={disabled || searching}>
      <legend>Thêm điểm dừng</legend>
      <div className="form-grid-2">
        <div className="field">
          <label htmlFor="add-stop-day">Ngày</label>
          <select
            id="add-stop-day"
            value={dayIndex}
            onChange={(e) => {
              setDayIndex(Number(e.target.value));
            }}
          >
            {days.map((date, index) => (
              <option key={date} value={index}>
                Ngày {index + 1} · {date}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="add-stop-query">Tìm địa điểm theo tên</label>
          <div className="add-item-row">
            <input
              id="add-stop-query"
              type="search"
              value={query}
              placeholder="Ví dụ: bảo tàng, cà phê"
              onChange={(e) => {
                setQuery(e.target.value);
              }}
            />
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => {
                void handleSearch();
              }}
            >
              {searching ? 'Đang tìm...' : 'Tìm'}
            </button>
          </div>
        </div>
      </div>
      {error !== null && <ProblemBanner error={error} />}
      {results !== null && results.length === 0 && (
        <p className="muted-note" role="status">
          Không tìm thấy địa điểm nào.
        </p>
      )}
      {results !== null && results.length > 0 && (
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="add-stop-place">Địa điểm</label>
            <select
              id="add-stop-place"
              value={placeId}
              onChange={(e) => {
                setPlaceId(e.target.value);
              }}
            >
              {results.map((place) => (
                <option key={place.id} value={place.id}>
                  {place.name} · {place.districtName}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <span className="field-label">Giờ đến và giờ đi</span>
            <div className="add-item-row">
              <input
                type="time"
                aria-label="Giờ đến của điểm dừng mới"
                value={arrive}
                onChange={(e) => {
                  setArrive(e.target.value);
                }}
              />
              <input
                type="time"
                aria-label="Giờ đi của điểm dừng mới"
                value={leave}
                onChange={(e) => {
                  setLeave(e.target.value);
                }}
              />
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={placeId === '' || timeInvalid}
                onClick={() => {
                  void handleAdd();
                }}
              >
                Thêm vào lịch trình
              </button>
            </div>
            {timeInvalid && (
              <p className="muted-note">Giờ đến và giờ đi phải khác nhau và không được để trống.</p>
            )}
            {overnight && <p className="muted-note">Điểm dừng qua đêm (+1 ngày).</p>}
          </div>
        </div>
      )}
    </fieldset>
  );
}
