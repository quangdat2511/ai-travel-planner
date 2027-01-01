import { type SubmitEvent, useCallback, useEffect, useState } from 'react';
import {
  COMPANION_REPORT_REASON_LABELS,
  type CompanionReport,
  listCompanionReports,
} from '../api/companions.js';
import {
  getAlerts,
  getDashboard,
  getTrace,
  listRuns,
  type OpsAlerts,
  type OpsDashboard,
  type OpsLogLine,
  type OpsRunSummary,
  type OpsTracedRun,
  searchLogs,
} from '../api/ops.js';
import { listAllReports, REPORT_REASON_LABELS, type StopReport } from '../api/reports.js';
import { useAuth } from '../auth/useAuth.js';

type Tab = 'dashboard' | 'runs' | 'trace' | 'logs' | 'alerts' | 'reports' | 'companion-reports';

const TABS: { id: Tab; label: string }[] = [
  { id: 'dashboard', label: 'Bảng số liệu' },
  { id: 'runs', label: 'Các lượt chạy' },
  { id: 'trace', label: 'Trace của một plan' },
  { id: 'logs', label: 'Log theo id' },
  { id: 'alerts', label: 'SLO và cảnh báo' },
  { id: 'reports', label: 'Báo lỗi điểm dừng' },
  { id: 'companion-reports', label: 'Báo cáo bạn đồng hành' },
];

const HOUR_CHOICES = [6, 24, 168, 720];

const CITY_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** An instant in city time (UTC+7), with the offset written out. */
function cityTime(iso: string): string {
  return `${CITY_TIME.format(new Date(iso))} (UTC+7)`;
}

function seconds(ms: number | null): string {
  return ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`;
}

function percent(value: number | null): string {
  return value === null ? '–' : `${(value * 100).toFixed(1)}%`;
}

function usd(value: number | null): string {
  return value === null ? '–' : `US$${value.toFixed(4)}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Không đọc được dữ liệu.';
}

function initialQuery(): { tab: Tab; planId: string; logId: string } {
  const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
  const planId = params.get('plan') ?? '';
  const logId = params.get('id') ?? '';
  if (planId !== '') return { tab: 'trace', planId, logId: planId };
  if (logId !== '') return { tab: 'logs', planId: '', logId };
  const tab = params.get('tab');
  if (tab === 'reports' || tab === 'companion-reports') return { tab, planId: '', logId: '' };
  return { tab: 'dashboard', planId: '', logId: '' };
}

export function OpsPage() {
  const { status, session } = useAuth();
  const [start] = useState(initialQuery);
  const [tab, setTab] = useState<Tab>(start.tab);
  const [planId, setPlanId] = useState(start.planId);
  const [logId, setLogId] = useState(start.logId);

  const openTrace = useCallback((id: string) => {
    setPlanId(id);
    setTab('trace');
  }, []);
  const openLogs = useCallback((id: string) => {
    setLogId(id);
    setTab('logs');
  }, []);

  if (status === 'loading') return <p>Đang kiểm tra phiên...</p>;
  if (session?.role !== 'admin') {
    return (
      <section aria-labelledby="ops-heading">
        <h1 id="ops-heading">Vận hành</h1>
        <div className="card">
          <p>Chỉ tài khoản admin xem được trang vận hành. Hãy đăng nhập bằng tài khoản admin.</p>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="ops-heading" className="ops-page">
      <h1 id="ops-heading">Vận hành: log, trace và cảnh báo</h1>
      <div className="plan-tabs" role="tablist" aria-label="Các trang vận hành">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === item.id}
            onClick={() => {
              setTab(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === 'dashboard' && <DashboardTab />}
      {tab === 'runs' && <RunsTab onOpenTrace={openTrace} onOpenLogs={openLogs} />}
      {tab === 'trace' && <TraceTab planId={planId} onPlanId={setPlanId} onOpenLogs={openLogs} />}
      {tab === 'logs' && <LogsTab logId={logId} onLogId={setLogId} onOpenTrace={openTrace} />}
      {tab === 'alerts' && <AlertsTab />}
      {tab === 'reports' && <ReportsTab onOpenTrace={openTrace} onOpenLogs={openLogs} />}
      {tab === 'companion-reports' && <CompanionReportsTab />}
    </section>
  );
}

function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string) {
  // The answer remembers the key that it is for. A new key shows "loading" until its answer comes.
  const [answer, setAnswer] = useState<{ key: string; data: T | null; error: string | null }>({
    key: '',
    data: null,
    error: null,
  });
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal)
      .then((data) => {
        setAnswer({ key, data, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setAnswer({ key, data: null, error: messageOf(error) });
      });
    return () => {
      controller.abort();
    };
    // `key` names what `load` reads, so the effect runs again when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const current = answer.key === key;
  return {
    data: current ? answer.data : null,
    error: current ? answer.error : null,
    loading: !current,
  };
}

function HoursPicker({ hours, onHours }: { hours: number; onHours: (hours: number) => void }) {
  return (
    <label className="ops-hours">
      Khoảng thời gian{' '}
      <select
        value={hours}
        onChange={(event) => {
          onHours(Number(event.target.value));
        }}
      >
        {HOUR_CHOICES.map((value) => (
          <option key={value} value={value}>
            {value < 48 ? `${String(value)} giờ qua` : `${String(value / 24)} ngày qua`}
          </option>
        ))}
      </select>
    </label>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="card ops-stat">
      <p className="ops-stat-label">{label}</p>
      <p className="ops-stat-value">{value}</p>
      {note !== undefined && <p className="muted-text ops-stat-note">{note}</p>}
    </div>
  );
}

function DashboardTab() {
  const [hours, setHours] = useState(24);
  const { data, error, loading } = useLoad<OpsDashboard>(
    (signal) => getDashboard(hours, signal),
    String(hours),
  );
  return (
    <div className="ops-tab">
      <HoursPicker hours={hours} onHours={setHours} />
      {loading && <p>Đang tải số liệu...</p>}
      {error !== null && <p role="alert">{error}</p>}
      {data !== null && <DashboardView board={data} />}
    </div>
  );
}

/** The bars of the chart: one for each hour, or one for each day when the hours do not fit. */
function planBars(hours: OpsDashboard['plansPerHour']) {
  if (hours.length <= 49) {
    const bars = hours.map(({ hour, plans }) => ({ key: hour, label: hour.slice(11, 13), plans }));
    return { title: 'Số plan mỗi giờ', bars };
  }
  const days = new Map<string, number>();
  for (const { hour, plans } of hours) {
    const day = hour.slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + plans);
  }
  const bars = [...days].map(([day, plans]) => ({ key: day, label: day.slice(8), plans }));
  return { title: 'Số plan mỗi ngày', bars };
}

function DashboardView({ board }: { board: OpsDashboard }) {
  const chart = planBars(board.plansPerHour);
  const maxPlans = Math.max(1, ...chart.bars.map((bar) => bar.plans));
  const errorCodes = Object.entries(board.modelErrors.byCode)
    .map(([code, count]) => `${code}: ${String(count)}`)
    .join(', ');
  return (
    <>
      <p className="muted-text">
        Từ {cityTime(board.window.from)} đến {cityTime(board.window.to)}.
      </p>
      <div className="ops-stats">
        <Stat
          label="Thời gian một plan (p50 / p90)"
          value={`${seconds(board.planTimeMs.p50)} / ${seconds(board.planTimeMs.p90)}`}
          note={`${String(board.planTimeMs.count)} plan có đủ hai bước`}
        />
        <Stat
          label="Thời gian một request agent (p50 / p90)"
          value={`${seconds(board.requestTimeMs.p50)} / ${seconds(board.requestTimeMs.p90)}`}
          note={`${String(board.requestTimeMs.count)} request`}
        />
        <Stat
          label="Tool call đúng cấu trúc"
          value={percent(board.toolCalls.share)}
          note={`${String(board.toolCalls.correctStructure)} / ${String(board.toolCalls.total)} call`}
        />
        <Stat
          label="Vòng sửa"
          value={String(board.repairRounds.total)}
          note={`${String(board.repairRounds.runsWithRepair)} / ${String(board.repairRounds.agentRuns)} lượt có sửa`}
        />
        <Stat
          label="Vi phạm validator đã chặn"
          value={String(board.violationsBlocked.byAgent + board.violationsBlocked.atSave)}
          note={`trong agent: ${String(board.violationsBlocked.byAgent)}, lúc Save: ${String(board.violationsBlocked.atSave)}`}
        />
        <Stat
          label="Lượt dừng vì giới hạn"
          value={String(
            board.limitStops.toolCalls + board.limitStops.timeout + board.limitStops.repairRounds,
          )}
          note={`12 call: ${String(board.limitStops.toolCalls)}, 90 giây: ${String(board.limitStops.timeout)}, 2 vòng sửa: ${String(board.limitStops.repairRounds)}`}
        />
        <Stat
          label="Lỗi và timeout của model"
          value={`${String(board.modelErrors.total)} lỗi, ${String(board.modelErrors.timeouts)} timeout`}
          {...(errorCodes === '' ? {} : { note: errorCodes })}
        />
        <Stat
          label="Chi phí model so với trần"
          value={`${usd(board.spend.totalUsd)} / ${usd(board.spend.capUsd)}`}
          note={`${percent(board.spend.shareOfCap)} của trần. Trong khoảng này: ${usd(board.spend.windowUsd)}. Một plan: ${usd(board.spend.perPlanUsd)}`}
        />
        <Stat
          label={`SLO ${board.slo.rule} (60 phút qua)`}
          value={percent(board.slo.lastHour.ratio)}
          note={`${String(board.slo.lastHour.good)} / ${String(board.slo.lastHour.total)} request trong ${String(board.slo.thresholdMs / 1000)} s. Mục tiêu ${percent(board.slo.target)}`}
        />
        <Stat
          label="Save"
          value={`${String(board.saves.agent + board.saves.manual)} được lưu`}
          note={`agent: ${String(board.saves.agent)}, thủ công: ${String(board.saves.manual)}, bị từ chối: ${String(board.saves.rejected)}`}
        />
      </div>
      <div className="card">
        <h2 className="ops-subheading">{chart.title}</h2>
        <ol className="ops-bars" aria-label={chart.title}>
          {chart.bars.map((bar) => (
            <li key={bar.key} title={`${bar.key}: ${String(bar.plans)} plan`}>
              <span
                className="ops-bar"
                style={{ height: `${String(Math.round((bar.plans / maxPlans) * 100))}%` }}
              />
              <span className="ops-bar-label">{bar.label}</span>
              <span className="sr-only">
                {bar.key}: {bar.plans} plan
              </span>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}

function outcomeText(run: {
  outcome: string;
  errorCode: string | null;
  limitReached: string | null;
}) {
  if (run.outcome === 'error') return `lỗi (${run.errorCode ?? '?'})`;
  if (run.outcome === 'limit') return `dừng ở giới hạn ${run.limitReached ?? ''}`;
  return 'ok';
}

function RunsTab({
  onOpenTrace,
  onOpenLogs,
}: {
  onOpenTrace: (planId: string) => void;
  onOpenLogs: (id: string) => void;
}) {
  const [hours, setHours] = useState(24);
  const { data, error, loading } = useLoad<OpsRunSummary[]>(
    (signal) => listRuns(hours, signal),
    String(hours),
  );
  return (
    <div className="ops-tab">
      <HoursPicker hours={hours} onHours={setHours} />
      {loading && <p>Đang tải các lượt chạy...</p>}
      {error !== null && <p role="alert">{error}</p>}
      {data?.length === 0 && <p>Không có lượt chạy nào trong khoảng này.</p>}
      {data !== null && data.length > 0 && (
        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>Bắt đầu</th>
                <th>Plan</th>
                <th>Bước</th>
                <th>Thời gian</th>
                <th>Kết quả</th>
                <th>Tool call</th>
                <th>Vòng sửa</th>
                <th>Vi phạm chặn</th>
                <th>Chi phí</th>
              </tr>
            </thead>
            <tbody>
              {data.map((run) => (
                <tr key={run.runId}>
                  <td>{cityTime(run.startedAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-quiet"
                      onClick={() => {
                        onOpenTrace(run.planId);
                      }}
                    >
                      {run.planId.slice(0, 8)}
                    </button>{' '}
                    <button
                      type="button"
                      className="btn-quiet"
                      onClick={() => {
                        onOpenLogs(run.planId);
                      }}
                    >
                      log
                    </button>
                  </td>
                  <td>
                    {run.phase} ({run.mode})
                  </td>
                  <td>{seconds(run.durationMs)}</td>
                  <td>{outcomeText(run)}</td>
                  <td>
                    {run.toolCallsOk} / {run.toolCalls}
                  </td>
                  <td>{run.repairRounds}</td>
                  <td>{run.blockedViolations}</td>
                  <td>{usd(run.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function IdForm({
  label,
  value,
  onSubmit,
}: {
  label: string;
  value: string;
  onSubmit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(draft.trim());
  }
  return (
    <form className="ops-id-form" onSubmit={submit}>
      <label>
        {label}{' '}
        <input
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          size={40}
        />
      </label>{' '}
      <button type="submit" className="btn-primary btn-sm">
        Xem
      </button>
    </form>
  );
}

function TraceTab({
  planId,
  onPlanId,
  onOpenLogs,
}: {
  planId: string;
  onPlanId: (id: string) => void;
  onOpenLogs: (id: string) => void;
}) {
  return (
    <div className="ops-tab">
      <IdForm label="Id của plan" value={planId} onSubmit={onPlanId} />
      {planId !== '' && <TraceView key={planId} planId={planId} onOpenLogs={onOpenLogs} />}
    </div>
  );
}

function TraceView({ planId, onOpenLogs }: { planId: string; onOpenLogs: (id: string) => void }) {
  const { data, error, loading } = useLoad<OpsTracedRun[]>(
    (signal) => getTrace(planId, signal),
    planId,
  );
  if (loading) return <p>Đang tải trace...</p>;
  if (error !== null) return <p role="alert">{error}</p>;
  if (data === null) return null;
  return (
    <>
      <p>
        Plan <code>{planId}</code>: {data.length} lượt.{' '}
        <button
          type="button"
          className="btn-quiet"
          onClick={() => {
            onOpenLogs(planId);
          }}
        >
          Xem mọi dòng log của plan này
        </button>
      </p>
      {data.map((run) => (
        <RunTrace key={run.runId} run={run} />
      ))}
    </>
  );
}

function stepDetail(step: OpsTracedRun['steps'][number]): string {
  const d = step.detail;
  if (step.kind === 'model') {
    if (d.errorCode !== undefined) return `lỗi ${d.errorCode}`;
    return `${String(d.inputTokens ?? 0)} token vào, ${String(d.outputTokens ?? 0)} token ra, ${usd(d.costUsd ?? 0)} (${d.costSource ?? ''})`;
  }
  if (step.kind === 'validator') {
    return `${String(d.violations ?? 0)} vi phạm${d.rules !== undefined && d.rules.length > 0 ? `: ${d.rules.join(', ')}` : ''}`;
  }
  return d.summary ?? '';
}

function RunTrace({ run }: { run: OpsTracedRun }) {
  const start = Date.parse(run.startedAt);
  const total = Math.max(1, run.durationMs);
  return (
    <div className="card ops-run">
      <h2 className="ops-subheading">
        {run.phase} · {seconds(run.durationMs)} · {outcomeText(run)}
      </h2>
      <p className="muted-text">
        <code>{run.runId}</code> · bắt đầu {cityTime(run.startedAt)} · model {run.model ?? '–'} ·{' '}
        {run.inputTokens} token vào, {run.outputTokens} token ra · {usd(run.costUsd)}
      </p>
      <div className="ops-table-wrap">
        <table className="ops-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Loại</th>
              <th>Tên</th>
              <th>Sau (ms)</th>
              <th>Thời gian (ms)</th>
              <th>Đúng</th>
              <th>Chi tiết</th>
              <th aria-hidden="true">Dòng thời gian</th>
            </tr>
          </thead>
          <tbody>
            {run.steps.map((step, index) => {
              const offset = Math.max(0, Date.parse(step.startedAt) - start);
              return (
                <tr key={`${step.startedAt}-${String(index)}`} className={step.ok ? '' : 'ops-bad'}>
                  <td>{index + 1}</td>
                  <td>{step.kind}</td>
                  <td>{step.name}</td>
                  <td>{offset}</td>
                  <td>{step.durationMs}</td>
                  <td>{step.ok ? 'có' : 'không'}</td>
                  <td>{stepDetail(step)}</td>
                  <td aria-hidden="true" className="ops-gantt">
                    <span
                      style={{
                        marginLeft: `${String(Math.min(100, (offset / total) * 100))}%`,
                        width: `${String(Math.max(1, Math.min(100, (step.durationMs / total) * 100)))}%`,
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LogsTab({
  logId,
  onLogId,
  onOpenTrace,
}: {
  logId: string;
  onLogId: (id: string) => void;
  onOpenTrace: (planId: string) => void;
}) {
  return (
    <div className="ops-tab">
      <IdForm label="Id của plan hoặc của lượt chạy" value={logId} onSubmit={onLogId} />
      {logId !== '' && <LogLines key={logId} id={logId} onOpenTrace={onOpenTrace} />}
    </div>
  );
}

function LogLines({ id, onOpenTrace }: { id: string; onOpenTrace: (planId: string) => void }) {
  const { data, error, loading } = useLoad<OpsLogLine[]>((signal) => searchLogs(id, signal), id);
  if (loading) return <p>Đang tìm log...</p>;
  if (error !== null) return <p role="alert">{error}</p>;
  if (data === null) return null;
  if (data.length === 0) return <p>Không có dòng log nào cho id này.</p>;
  const planId = data.find((line) => line.planId !== null)?.planId ?? null;
  return (
    <>
      <p>
        {data.length} dòng log.{' '}
        {planId !== null && (
          <button
            type="button"
            className="btn-quiet"
            onClick={() => {
              onOpenTrace(planId);
            }}
          >
            Mở trace của plan
          </button>
        )}
      </p>
      <div className="ops-table-wrap">
        <table className="ops-table ops-logs">
          <thead>
            <tr>
              <th>Thời gian</th>
              <th>Mức</th>
              <th>Service</th>
              <th>Sự kiện</th>
              <th>Run</th>
              <th>Nội dung</th>
              <th>Thuộc tính</th>
            </tr>
          </thead>
          <tbody>
            {data.map((line, index) => (
              <tr key={`${line.time}-${String(index)}`} className={`ops-level-${line.level}`}>
                <td>{cityTime(line.time)}</td>
                <td>{line.level}</td>
                <td>{line.service}</td>
                <td>{line.event}</td>
                <td>{line.runId ?? '–'}</td>
                <td>{line.message}</td>
                <td>
                  <code>{JSON.stringify(line.attrs)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** docs/contract/reports.md, section 5: each report links to the trace and the log of its run. */
function ReportsTab({
  onOpenTrace,
  onOpenLogs,
}: {
  onOpenTrace: (planId: string) => void;
  onOpenLogs: (id: string) => void;
}) {
  const { data, error, loading } = useLoad<StopReport[]>(
    (signal) => listAllReports(200, signal),
    'reports',
  );
  if (loading) return <p>Đang tải báo lỗi...</p>;
  if (error !== null) return <p role="alert">{error}</p>;
  if (data === null) return null;
  if (data.length === 0) return <p>Chưa có báo lỗi nào.</p>;
  return (
    <div className="ops-tab">
      <div className="ops-table-wrap">
        <table className="ops-table">
          <thead>
            <tr>
              <th>Lúc báo</th>
              <th>Điểm dừng</th>
              <th>Lý do</th>
              <th>Ghi chú</th>
              <th>Lượt chạy</th>
            </tr>
          </thead>
          <tbody>
            {data.map((report) => (
              <tr key={report.id}>
                <td>{cityTime(report.createdAt)}</td>
                <td>
                  {report.placeId} · {report.date} {report.arrive}–{report.leave} (ngày{' '}
                  {report.dayIndex + 1}, điểm {report.stopIndex + 1}, bản #{report.planRevision})
                </td>
                <td>{REPORT_REASON_LABELS[report.reason]}</td>
                <td>{report.note ?? ''}</td>
                <td>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      onOpenTrace(report.planId);
                    }}
                  >
                    Trace của plan
                  </button>{' '}
                  {report.runId === null ? (
                    <span className="muted-note">không có lượt chạy</span>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => {
                        if (report.runId !== null) onOpenLogs(report.runId);
                      }}
                    >
                      Log của lượt chạy
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** docs/contract/companions.md, section 6. The API gives user ids only, no name and no email. */
function CompanionReportsTab() {
  const { data, error, loading } = useLoad<CompanionReport[]>(
    (signal) => listCompanionReports(200, signal),
    'companion-reports',
  );
  if (loading) return <p>Đang tải báo cáo bạn đồng hành...</p>;
  if (error !== null) return <p role="alert">{error}</p>;
  if (data === null) return null;
  if (data.length === 0) return <p>Chưa có báo cáo bạn đồng hành nào.</p>;
  return (
    <div className="ops-tab">
      <div className="ops-table-wrap">
        <table className="ops-table">
          <thead>
            <tr>
              <th>Lúc báo</th>
              <th>Người báo cáo</th>
              <th>Người bị báo cáo</th>
              <th>Lý do</th>
              <th>Ghi chú</th>
            </tr>
          </thead>
          <tbody>
            {data.map((report) => (
              <tr key={report.id}>
                <td>{cityTime(report.createdAt)}</td>
                <td>
                  <code>{report.reporterId}</code>
                </td>
                <td>
                  <code>{report.reportedId}</code>
                </td>
                <td>{COMPANION_REPORT_REASON_LABELS[report.reason]}</td>
                <td>{report.note ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AlertsTab() {
  const { data, error, loading } = useLoad<OpsAlerts>((signal) => getAlerts(signal), 'alerts');
  if (loading) return <p>Đang tải cảnh báo...</p>;
  if (error !== null) return <p role="alert">{error}</p>;
  if (data === null) return null;
  return (
    <div className="ops-tab">
      <div className="card">
        <h2 className="ops-subheading">SLO {data.slo.rule}</h2>
        <p>
          {percent(data.slo.target)} request agent trong {data.slo.windowMinutes} phút qua trả kết
          quả trong {data.slo.thresholdMs / 1000} giây. Một request lỗi tính là request xấu. Cảnh
          báo chỉ xét khi có ít nhất {data.slo.minRuns} request trong cửa sổ.
        </p>
      </div>
      {data.alerts.length === 0 ? (
        <p>Cảnh báo chưa kêu lần nào.</p>
      ) : (
        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>Kêu lúc</th>
                <th>Hết lúc</th>
                <th>Tỉ lệ tốt</th>
                <th>Số request</th>
                <th>Đã gửi email</th>
                <th>Nội dung</th>
              </tr>
            </thead>
            <tbody>
              {data.alerts.map((alert) => (
                <tr key={alert.id}>
                  <td>{cityTime(alert.firedAt)}</td>
                  <td>{alert.resolvedAt === null ? 'đang mở' : cityTime(alert.resolvedAt)}</td>
                  <td>{percent(alert.observed)}</td>
                  <td>{alert.windowRuns}</td>
                  <td>{alert.notified ? 'có' : 'không'}</td>
                  <td>{alert.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
