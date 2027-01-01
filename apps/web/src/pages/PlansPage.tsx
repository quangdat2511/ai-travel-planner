import {
  ArrowLeftIcon,
  CheckCircleIcon,
  MapPinAreaIcon,
  PlusCircleIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
} from '@phosphor-icons/react';
import { type SubmitEvent, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { type Group, listGroups } from '../api/groups.js';
import { formatVnd, getPlaceDetail, type PlaceDetail } from '../api/places.js';
import {
  type BudgetMode,
  buildPlanPrompt,
  conflictPlanOf,
  confirmPlaces,
  createTrip,
  editPlan,
  listPlans,
  listTrips,
  type Plan,
  type PlanMode,
  type PlanSchedule,
  savePlan,
  startPlan,
  type Trip,
} from '../api/plans.js';
import { useAuth } from '../auth/useAuth.js';
import { PlanScheduleView } from '../components/PlanScheduleView.js';
import { ProblemBanner } from '../components/ProblemBanner.js';
import { ProposedPlacesView } from '../components/ProposedPlacesView.js';
import { pickSelected, rememberSelected } from '../selection.js';

export interface PlansPageProps {
  onGoToAuth: () => void;
  onGoToGroups: () => void;
}

function defaultTripDates(): { startDate: string; endDate: string } {
  const now = new Date(Date.now() + 7 * 3_600_000);
  const next = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const toIso = (d: Date) => d.toISOString().slice(0, 10);
  return { startDate: toIso(now), endDate: toIso(next) };
}

const steps = [
  { label: 'Yêu cầu chuyến đi', detail: 'Ngày giờ và ngân sách' },
  { label: 'Chọn địa điểm', detail: 'Xác nhận lần 1' },
  { label: 'Kiểm tra và lưu', detail: 'Xác nhận lần 2' },
];

/** Every date from `start` to `end`, both included, as YYYY-MM-DD. */
function tripDatesOf(trip: Trip | undefined): string[] {
  if (trip === undefined) return [];
  const dates: string[] = [];
  const day = new Date(`${trip.startDate}T00:00:00Z`);
  const last = new Date(`${trip.endDate}T00:00:00Z`);
  while (day.getTime() <= last.getTime() && dates.length < 31) {
    dates.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return dates;
}

function collectPlanPlaceIds(plan: Plan): string[] {
  const ids = new Set<string>();
  for (const item of plan.proposedPlaces) {
    ids.add(item.placeId);
  }
  if (plan.schedule !== null) {
    for (const day of plan.schedule.days) {
      for (const stop of day.stops) {
        ids.add(stop.placeId);
      }
    }
  }
  return [...ids];
}

function statusLabel(status: Plan['status']): string {
  if (status === 'proposed') return 'Đề xuất (riêng tư)';
  if (status === 'draft') return 'Bản nháp (riêng tư)';
  return 'Đã Save (công khai nhóm)';
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${String(Date.now())}`;
}

export function PlansPage({ onGoToAuth, onGoToGroups }: PlansPageProps) {
  const { status, session } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [trips, setTrips] = useState<Trip[]>([]);
  const [selectedTripId, setSelectedTripId] = useState<string>('__new__');
  const [plans, setPlans] = useState<Plan[]>([]);
  const [activePlan, setActivePlan] = useState<Plan | null>(null);
  const [placeMap, setPlaceMap] = useState<Map<string, PlaceDetail>>(() => new Map());
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [switchingGroup, setSwitchingGroup] = useState(false);
  const [loadedTripId, setLoadedTripId] = useState<string | null>(null);

  const [error, setError] = useState<unknown>(null);
  const [confirmationError, setConfirmationError] = useState<unknown>(null);
  const [validationError, setValidationError] = useState<unknown>(null);
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [confirmingPlaces, setConfirmingPlaces] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [savingFinal, setSavingFinal] = useState(false);
  /** Editing together: the user's change and the newer plan that another member saved first. */
  const [conflict, setConflict] = useState<{ mine: PlanSchedule; current: Plan } | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const loadingPlans = selectedTripId !== '__new__' && selectedTripId !== loadedTripId;
  const busy = submittingRequest || confirmingPlaces || savingDraft || savingFinal;

  const initialDates = defaultTripDates();
  const [tripTitle, setTripTitle] = useState('Chuyến đi cuối tuần');
  const [startDate, setStartDate] = useState(initialDates.startDate);
  const [endDate, setEndDate] = useState(initialDates.endDate);
  const [startTime, setStartTime] = useState('08:30');
  const [endTime, setEndTime] = useState('21:00');
  const [startPoint, setStartPoint] = useState('Quận 1, TP.HCM');
  const [budgetMode, setBudgetMode] = useState<BudgetMode>('group');
  const [budgetAmountInput, setBudgetAmountInput] = useState('');
  const [notes, setNotes] = useState('');
  const [planMode, setPlanMode] = useState<PlanMode>('agent');

  const loadTripsForGroup = useCallback(async (groupId: string, signal?: AbortSignal) => {
    const items = await listTrips(groupId, signal);
    if (signal?.aborted === true) return;
    setTrips(items);
    const trip = pickSelected('trip', items);
    if (trip !== null) {
      setSelectedTripId(trip.id);
    } else {
      setSelectedTripId('__new__');
      setPlans([]);
      setActivePlan(null);
    }
  }, []);

  useEffect(() => {
    if (status !== 'authenticated') return;
    const controller = new AbortController();
    void listGroups(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setGroups(items);
        const preferred = pickSelected('group', items)?.id ?? '';
        setSelectedGroupId(preferred);
        if (preferred !== '') {
          return loadTripsForGroup(preferred, controller.signal);
        }
        return undefined;
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted) setGroupsLoaded(true);
      });
    return () => {
      controller.abort();
    };
  }, [status, loadTripsForGroup]);

  useEffect(() => {
    if (status !== 'authenticated' || !loadingPlans) {
      return;
    }
    const controller = new AbortController();
    void listPlans(selectedTripId, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setPlans(items);
        setActivePlan(items[items.length - 1] ?? null);
        setValidationError(null);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedTripId(selectedTripId);
      });
    return () => {
      controller.abort();
    };
  }, [status, selectedTripId, loadingPlans]);

  const uncachedPlaceIds = useEffectEvent((plan: Plan) =>
    collectPlanPlaceIds(plan).filter((id) => !placeMap.has(id)),
  );
  useEffect(() => {
    if (activePlan === null) return;
    const missing = uncachedPlaceIds(activePlan);
    if (missing.length === 0) return;

    const controller = new AbortController();
    void Promise.allSettled(missing.map((id) => getPlaceDetail(id, controller.signal))).then(
      (results) => {
        if (controller.signal.aborted) return;
        setPlaceMap((prev) => {
          const next = new Map(prev);
          results.forEach((result) => {
            if (result.status === 'fulfilled') {
              next.set(result.value.id, result.value);
            }
          });
          return next;
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, [activePlan]);

  useEffect(() => {
    if (pendingFocus.current === null) return;
    document.getElementById(pendingFocus.current)?.focus();
    pendingFocus.current = null;
  }, [activePlan]);

  if (status !== 'authenticated' || session === null) {
    return (
      <div className="stack-page">
        <section className="card">
          <h1>Lập kế hoạch &amp; Lịch trình</h1>
          <p>Bạn cần đăng nhập để tạo chuyến đi, nhận đề xuất địa điểm và lưu lịch trình nhóm.</p>
          <button type="button" className="btn-primary" onClick={onGoToAuth}>
            Đi tới trang Đăng nhập / Đăng ký
          </button>
        </section>
      </div>
    );
  }

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) ?? null;
  const myMember = selectedGroup?.members.find((m) => m.userId === session.id) ?? null;

  async function handleSelectGroup(nextGroupId: string) {
    setSelectedGroupId(nextGroupId);
    setError(null);
    setValidationError(null);
    setConfirmationError(null);
    setActivePlan(null);
    setPlans([]);
    setTrips([]);
    setSelectedTripId('__new__');
    setLoadedTripId(null);
    if (nextGroupId === '') return;
    rememberSelected('group', nextGroupId);
    setSwitchingGroup(true);
    try {
      await loadTripsForGroup(nextGroupId);
    } catch (err) {
      setError(err);
    } finally {
      setSwitchingGroup(false);
    }
  }

  async function handleStartPlanning(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedGroup === null || busy || switchingGroup || loadingPlans) return;
    setError(null);
    setValidationError(null);
    setSubmittingRequest(true);
    try {
      let targetTripId = selectedTripId;
      if (targetTripId === '__new__' || targetTripId === '') {
        const createdTrip = await createTrip(selectedGroup.id, {
          title: tripTitle,
          startDate,
          endDate,
        });
        setTrips((prev) => [...prev, createdTrip]);
        setLoadedTripId(createdTrip.id);
        setSelectedTripId(createdTrip.id);
        rememberSelected('trip', createdTrip.id);
        targetTripId = createdTrip.id;
      }

      const rawBudget = budgetAmountInput.trim();
      const parsedBudget = rawBudget === '' ? null : Math.trunc(Number(rawBudget));
      const prompt = buildPlanPrompt({
        startTime,
        endTime,
        startPoint,
        budgetMode,
        budgetAmountVnd:
          parsedBudget !== null && Number.isFinite(parsedBudget) ? parsedBudget : null,
        notes,
      });

      const idempotencyKey = createIdempotencyKey();

      const createdPlan = await startPlan(
        targetTripId,
        { ...(prompt === undefined ? {} : { prompt }), mode: planMode },
        idempotencyKey,
      );
      setPlans((prev) => [...prev.filter((plan) => plan.id !== createdPlan.id), createdPlan]);
      pendingFocus.current =
        createdPlan.mode === 'manual' ? 'schedule-heading' : 'proposed-heading';
      setConfirmationError(null);
      setActivePlan(createdPlan);
    } catch (err) {
      setError(err);
    } finally {
      setSubmittingRequest(false);
    }
  }

  async function handleConfirmPlaces(pinnedPlaceIds: string[], removedPlaceIds: string[]) {
    if (activePlan === null || busy) return;
    setError(null);
    setValidationError(null);
    setConfirmationError(null);
    setConfirmingPlaces(true);
    try {
      const updated = await confirmPlaces(activePlan.id, {
        pinnedPlaceIds,
        removedPlaceIds,
      });
      pendingFocus.current = 'schedule-heading';
      setActivePlan(updated);
      setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (err) {
      setConfirmationError(err);
    } finally {
      setConfirmingPlaces(false);
    }
  }

  async function handleUpdateDraft(schedule: PlanSchedule) {
    if (activePlan === null || busy) return;
    setError(null);
    setValidationError(null);
    setSavingDraft(true);
    try {
      const updated = await editPlan(activePlan.id, schedule, activePlan.revision);
      setActivePlan(updated);
      setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (err) {
      setValidationError(err);
    } finally {
      setSavingDraft(false);
    }
  }

  /** Editing together: sends the change from `base`, and keeps it when another member was first. */
  async function handleGroupEdit(schedule: PlanSchedule, base: Plan) {
    if (busy) return;
    setError(null);
    setValidationError(null);
    setSavingDraft(true);
    try {
      const updated = await editPlan(base.id, schedule, base.revision);
      setConflict(null);
      pendingFocus.current = 'schedule-heading';
      setActivePlan(updated);
      setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (err) {
      const current = conflictPlanOf(err);
      if (current === null) {
        setValidationError(err);
      } else {
        setConflict({ mine: schedule, current });
        setPlans((prev) => prev.map((p) => (p.id === current.id ? current : p)));
      }
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleSave(schedule: PlanSchedule) {
    if (activePlan === null || busy) return;
    setError(null);
    setValidationError(null);
    setSavingFinal(true);
    try {
      const saved = await savePlan(activePlan.id, schedule);
      pendingFocus.current = 'schedule-heading';
      setActivePlan(saved);
      setPlans((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
    } catch (err) {
      setValidationError(err);
    } finally {
      setSavingFinal(false);
    }
  }

  const currentStep = activePlan === null ? 0 : activePlan.status === 'proposed' ? 1 : 2;

  return (
    <div className="stack-page">
      <header className="page-heading">
        <h1>Lập kế hoạch chuyến đi</h1>
        <p>Chọn địa điểm trước, rồi kiểm tra lịch trình và chi phí trước khi chia sẻ với nhóm.</p>
      </header>

      <ProblemBanner error={error} />

      {!groupsLoaded ? (
        <p className="card muted-text" role="status">
          Đang tải nhóm và chuyến đi...
        </p>
      ) : groups.length === 0 ? (
        error === null && (
          <section className="card">
            <h2>Bạn chưa tham gia nhóm nào</h2>
            <p>Hãy tạo nhóm hoặc tham gia bằng liên kết mời trước khi lập kế hoạch.</p>
            <button type="button" className="btn-primary" onClick={onGoToGroups}>
              Đi tới trang Nhóm
            </button>
          </section>
        )
      ) : (
        <>
          <ol className="planner-progress" aria-label="Các bước lập kế hoạch">
            {steps.map((step, index) => {
              const StepIcon =
                index === 0 ? SparkleIcon : index === 1 ? MapPinAreaIcon : CheckCircleIcon;
              const isCompleted = index < currentStep;
              return (
                <li
                  key={step.label}
                  className={isCompleted ? 'is-completed' : undefined}
                  aria-current={index === currentStep ? 'step' : undefined}
                >
                  <span className="planner-step-title">
                    <StepIcon
                      size={16}
                      weight={index === currentStep ? 'fill' : 'regular'}
                      aria-hidden="true"
                    />
                    <span>
                      {index + 1}. {step.label}
                    </span>
                  </span>
                  <small>{step.detail}</small>
                </li>
              );
            })}
          </ol>
          <section
            className={`card ${planMode === 'agent' ? 'ai-planner-card' : ''}`}
            aria-labelledby="request-form-heading"
          >
            <div className="step-header">
              <div>
                <h2 id="request-form-heading">Bước 1: Yêu cầu lập kế hoạch</h2>
                <p className="muted-note">
                  Chọn nhóm, chuyến đi và khung giờ để bắt đầu lên lịch trình.
                </p>
              </div>
              {planMode === 'agent' && (
                <span className="badge badge-ai">
                  <SparkleIcon size={14} weight="fill" aria-hidden="true" />
                  <span>Trợ lý AI</span>
                </span>
              )}
            </div>
            <form onSubmit={(e) => void handleStartPlanning(e)}>
              <fieldset className="planner-form plain-fieldset" disabled={busy || switchingGroup}>
                <legend className="sr-only">Thông tin chuyến đi</legend>
                <fieldset className="plan-mode-choice">
                  <legend>Cách lập lịch trình</legend>
                  <div className="plan-mode-options">
                    <label
                      className={`mode-option-card ${planMode === 'agent' ? 'is-selected' : ''}`}
                    >
                      <input
                        type="radio"
                        name="plan-mode"
                        value="agent"
                        checked={planMode === 'agent'}
                        onChange={() => {
                          setPlanMode('agent');
                        }}
                      />
                      <span className="mode-option-label">
                        <SparkleIcon size={16} weight="duotone" aria-hidden="true" />
                        <span>Agent gợi ý địa điểm và lập lịch</span>
                      </span>
                    </label>
                    <label
                      className={`mode-option-card ${planMode === 'manual' ? 'is-selected' : ''}`}
                    >
                      <input
                        type="radio"
                        name="plan-mode"
                        value="manual"
                        checked={planMode === 'manual'}
                        onChange={() => {
                          setPlanMode('manual');
                        }}
                      />
                      <span className="mode-option-label">
                        <SlidersHorizontalIcon size={16} weight="duotone" aria-hidden="true" />
                        <span>Tự lập lịch trình (thủ công)</span>
                      </span>
                    </label>
                  </div>
                  <p className="muted-note">
                    Cả hai cách dùng cùng dữ liệu địa điểm, cùng cách tính chi phí và cùng bộ kiểm
                    tra V1–V5 khi Save.
                  </p>
                </fieldset>
                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="plan-group-select">Nhóm</label>
                    <select
                      id="plan-group-select"
                      value={selectedGroupId}
                      onChange={(e) => {
                        void handleSelectGroup(e.target.value);
                      }}
                    >
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} ({g.members.length} thành viên)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field">
                    <div className="field-label-row">
                      <label htmlFor="plan-trip-select">Chuyến đi</label>
                      {selectedTripId !== '__new__' && (
                        <button
                          type="button"
                          className="btn-accent btn-sm"
                          onClick={() => {
                            setSelectedTripId('__new__');
                            setLoadedTripId(null);
                            setPlans([]);
                            setActivePlan(null);
                            setError(null);
                            setConfirmationError(null);
                            setValidationError(null);
                            window.setTimeout(() => {
                              document.getElementById('trip-title-input')?.focus();
                            }, 0);
                          }}
                        >
                          <PlusCircleIcon size={15} weight="bold" aria-hidden="true" />
                          <span>Tạo chuyến đi mới</span>
                        </button>
                      )}
                    </div>
                    <select
                      id="plan-trip-select"
                      value={selectedTripId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedTripId(nextId);
                        if (nextId !== '__new__') rememberSelected('trip', nextId);
                        setLoadedTripId(null);
                        setPlans([]);
                        setActivePlan(null);
                        setError(null);
                        setConfirmationError(null);
                        setValidationError(null);
                      }}
                    >
                      <option value="__new__">+ Tạo chuyến đi mới</option>
                      {trips.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title} ({t.startDate} → {t.endDate})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {selectedGroup !== null && (
                  <p className="budget-context-note">
                    Ngân sách nhóm hiện tại:{' '}
                    <strong>
                      {selectedGroup.budgetVnd === null
                        ? 'Chưa đặt'
                        : formatVnd(selectedGroup.budgetVnd)}
                    </strong>
                    {' · '}Mức trần cá nhân của bạn:{' '}
                    <strong>
                      {myMember?.spendingCapVnd === null || myMember?.spendingCapVnd === undefined
                        ? 'Chưa đặt'
                        : formatVnd(myMember.spendingCapVnd)}
                    </strong>
                  </p>
                )}

                {selectedTripId === '__new__' && (
                  <div className="new-trip-panel">
                    <div className="new-trip-panel-header">
                      <div>
                        <h3>Chuyến đi mới</h3>
                        <p className="muted-note">
                          Điền tên và ngày đi để tạo chuyến đi mới cho nhóm ngay khi lập kế hoạch.
                        </p>
                      </div>
                      {trips.length > 0 && trips[0] !== undefined && (
                        <button
                          type="button"
                          className="btn-quiet btn-sm"
                          onClick={() => {
                            const fallbackTrip = pickSelected('trip', trips);
                            if (fallbackTrip === null) return;
                            setSelectedTripId(fallbackTrip.id);
                            setLoadedTripId(null);
                            setError(null);
                          }}
                        >
                          <ArrowLeftIcon size={15} weight="regular" aria-hidden="true" />
                          <span>Quay lại chuyến đi có sẵn</span>
                        </button>
                      )}
                    </div>
                    <div className="form-grid-3">
                      <div className="field">
                        <label htmlFor="trip-title-input">Tên chuyến đi</label>
                        <input
                          id="trip-title-input"
                          type="text"
                          required
                          value={tripTitle}
                          onChange={(e) => {
                            setTripTitle(e.target.value);
                          }}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="trip-start-date">Ngày bắt đầu</label>
                        <input
                          id="trip-start-date"
                          type="date"
                          required
                          value={startDate}
                          onChange={(e) => {
                            setStartDate(e.target.value);
                          }}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="trip-end-date">Ngày kết thúc</label>
                        <input
                          id="trip-end-date"
                          type="date"
                          required
                          value={endDate}
                          onChange={(e) => {
                            setEndDate(e.target.value);
                          }}
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div className="form-grid-3">
                  <div className="field">
                    <label htmlFor="plan-start-time">Giờ bắt đầu</label>
                    <input
                      id="plan-start-time"
                      type="time"
                      required
                      value={startTime}
                      onChange={(e) => {
                        setStartTime(e.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="plan-end-time">Giờ kết thúc</label>
                    <input
                      id="plan-end-time"
                      type="time"
                      required
                      value={endTime}
                      onChange={(e) => {
                        setEndTime(e.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="plan-start-point">Điểm xuất phát</label>
                    <input
                      id="plan-start-point"
                      type="text"
                      placeholder="Ví dụ: Quận 1, TP.HCM"
                      value={startPoint}
                      onChange={(e) => {
                        setStartPoint(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="plan-budget-mode">Loại ngân sách</label>
                    <select
                      id="plan-budget-mode"
                      value={budgetMode}
                      onChange={(e) => {
                        setBudgetMode(e.target.value as BudgetMode);
                      }}
                    >
                      <option value="group">Ngân sách nhóm</option>
                      <option value="personal">Ngân sách cá nhân</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="plan-budget-amount">Ngân sách dự kiến (VNĐ, tùy chọn)</label>
                    <input
                      id="plan-budget-amount"
                      type="number"
                      min={0}
                      step={1}
                      placeholder="Ví dụ: 500000"
                      value={budgetAmountInput}
                      onChange={(e) => {
                        setBudgetAmountInput(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="plan-notes-input">Yêu cầu / sở thích thêm</label>
                  <textarea
                    id="plan-notes-input"
                    rows={2}
                    placeholder="Ví dụ: Ưu tiên bảo tàng buổi sáng, cà phê yên tĩnh và ăn tối quận 3"
                    value={notes}
                    onChange={(e) => {
                      setNotes(e.target.value);
                    }}
                  />
                </div>

                <div className="form-actions">
                  <button type="submit" className="btn-primary" disabled={loadingPlans}>
                    {planMode === 'agent' && (
                      <SparkleIcon size={16} weight="fill" aria-hidden="true" />
                    )}
                    <span>
                      {planMode === 'manual'
                        ? submittingRequest
                          ? 'Đang tạo bản nháp...'
                          : 'Tạo bản nháp tự lập'
                        : submittingRequest
                          ? 'Đang tìm đề xuất...'
                          : 'Gợi ý 8–12 địa điểm'}
                    </span>
                  </button>
                  {submittingRequest && planMode === 'agent' && (
                    <span className="ai-thinking-pill" role="status">
                      <span className="ai-pulse-dot" aria-hidden="true" />
                      <span>Đang tìm địa điểm phù hợp. Vui lòng đợi.</span>
                    </span>
                  )}
                </div>
              </fieldset>
            </form>
          </section>

          {(switchingGroup || loadingPlans) && (
            <p className="card muted-text" role="status">
              Đang tải lịch trình...
            </p>
          )}
          {!switchingGroup &&
            !loadingPlans &&
            selectedTripId !== '__new__' &&
            plans.length === 0 &&
            !submittingRequest &&
            error === null && (
              <p className="card muted-text" role="status">
                Chuyến đi này chưa có lịch trình hiển thị với bạn.
              </p>
            )}

          {plans.length > 0 && (
            <section className="card" aria-label="Danh sách lịch trình của chuyến đi">
              <h2>Các lịch trình trong chuyến đi</h2>
              <p className="muted-note">
                Chỉ lịch trình <strong>Đã Save</strong> mới hiển thị với thành viên khác trong nhóm.
              </p>
              <div className="plan-tabs">
                {plans.map((p, index) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={busy}
                    aria-pressed={activePlan?.id === p.id}
                    className={`tab-btn ${activePlan?.id === p.id ? 'active' : ''}`}
                    onClick={() => {
                      setActivePlan(p);
                      setConflict(null);
                      setConfirmationError(null);
                      setValidationError(null);
                    }}
                  >
                    Kế hoạch #{index + 1} · {statusLabel(p.status)}
                    {p.mode === 'manual' ? ' · Thủ công' : ''}
                  </button>
                ))}
              </div>
            </section>
          )}

          {activePlan !== null && activePlan.status === 'proposed' && (
            <ProposedPlacesView
              key={activePlan.id}
              plan={activePlan}
              placeMap={placeMap}
              confirming={confirmingPlaces}
              error={confirmationError}
              onConfirm={(pinned, removed) => {
                void handleConfirmPlaces(pinned, removed);
              }}
            />
          )}

          {activePlan !== null &&
            selectedGroup !== null &&
            (activePlan.status === 'draft' || activePlan.status === 'saved') && (
              <PlanScheduleView
                key={`${activePlan.id}-${String(activePlan.revision)}`}
                plan={activePlan}
                group={selectedGroup}
                placeMap={placeMap}
                tripDates={tripDatesOf(trips.find((t) => t.id === activePlan.tripId))}
                onPlaceLoaded={(place) => {
                  setPlaceMap((prev) => new Map(prev).set(place.id, place));
                }}
                savingDraft={savingDraft}
                savingFinal={savingFinal}
                validationError={validationError}
                onUpdateDraft={(schedule) => {
                  void handleUpdateDraft(schedule);
                }}
                onSave={(schedule) => {
                  void handleSave(schedule);
                }}
                conflict={conflict?.current.id === activePlan.id ? conflict : null}
                onGroupEdit={(schedule) => {
                  void handleGroupEdit(schedule, activePlan);
                }}
                onKeepTheirs={() => {
                  if (conflict === null) return;
                  setActivePlan(conflict.current);
                  setConflict(null);
                }}
                onRetryMine={() => {
                  if (conflict === null) return;
                  void handleGroupEdit(conflict.mine, conflict.current);
                }}
              />
            )}
        </>
      )}
    </div>
  );
}
