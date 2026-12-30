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

function isStopTimeInvalid(arrive: string, leave: string): boolean {
  return arrive === '' || leave === '' || arrive === leave;
}

function isOvernightStop(arrive: string, leave: string): boolean {
  return arrive !== '' && leave !== '' && leave < arrive;
}

function parseRuleAndStopLabel(
  parameter: string,
  detail: string,
  schedule: PlanSchedule,
  placeMap: ReadonlyMap<string, PlaceDetail>,
): { rule: string | null; stopLabel: string; message: string } {
  const ruleMatch = /^(V[1-5]):\s*(.*)$/.exec(detail);
  const rule = ruleMatch?.[1] ?? null;
  const message = ruleMatch?.[2] ?? detail;

  const pathMatch = /^days\[(\d+)\]\.stops\[(\d+)\]/.exec(parameter);
  if (pathMatch !== null) {
    const dayIndex = Number(pathMatch[1]);
    const stopIndex = Number(pathMatch[2]);
    const stop = schedule.days[dayIndex]?.stops[stopIndex];
    const placeName = stop ? (placeMap.get(stop.placeId)?.name ?? stop.placeId) : null;
    const stopLabel = placeName
      ? `Ngày ${dayIndex + 1}, Điểm dừng #${stopIndex + 1} (${placeName})`
      : `Ngày ${dayIndex + 1}, Điểm dừng #${stopIndex + 1}`;
    return { rule, stopLabel, message };
  }

  return { rule, stopLabel: parameter, message };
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
  /** True while the user can change stops: a private draft, or a saved plan in group edit. */
  const editing = !isSaved || groupEditing;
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
            Lịch trình chưa hợp lệ theo bộ kiểm tra (Validator V1–V5)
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
                <li key={`${entry.parameter}-${String(idx)}`}>
                  {parsed.rule !== null && <span className="badge badge-rule">{parsed.rule}</span>}{' '}
                  <strong>{parsed.stopLabel}</strong>: {parsed.message}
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
        {draftSchedule.days.map((day, dayIndex) => (
          <div key={day.date} className="schedule-day">
            <h3>
              Ngày {dayIndex + 1} · {day.date}
            </h3>
            {day.stops.length === 0 ? (
              <p className="muted-note">Không có điểm dừng trong ngày này.</p>
            ) : (
              <div className="stop-list">
                {day.stops.map((stop, stopIndex) => {
                  const stopKey = `${day.date}-${stop.placeId}-${String(stopIndex)}`;
                  const place = placeMap.get(stop.placeId);
                  const stopCost = plan.cost?.stops.find(
                    (s) => s.dayIndex === dayIndex && s.stopIndex === stopIndex,
                  );
                  const menuItems = place?.menu ?? [];
                  const currentMemberId =
                    selectedMemberByStop[stopKey] ?? group.members[0]?.userId ?? '';
                  const currentItemId = selectedItemByStop[stopKey] ?? menuItems[0]?.itemId ?? '';

                  return (
                    <article key={stopKey} className="stop-card">
                      <div className="stop-card-header">
                        <div>
                          <h4>
                            #{stopIndex + 1} · {place?.name ?? stop.placeId}
                          </h4>
                          {place !== undefined && (
                            <p className="place-meta">
                              {place.typeName} · {place.districtName}
                            </p>
                          )}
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
                              const memberName = memberNameById.get(item.memberId) ?? item.memberId;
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
        ))}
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
