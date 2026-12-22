import { useEffect, useState } from 'react';
import type { PlaceDetail } from '../api/places.js';
import {
  listPlanReports,
  REPORT_REASON_LABELS,
  reportStop,
  type ReportReason,
  type StopReport,
} from '../api/reports.js';
import { ProblemBanner } from './ProblemBanner.js';

const REASONS = Object.keys(REPORT_REASON_LABELS) as ReportReason[];

/** A "Báo lỗi" button on one stop, with its small form (docs/contract/reports.md, section 3). */
export function StopReportButton({
  planId,
  dayIndex,
  stopIndex,
  placeName,
  onReported,
}: {
  planId: string;
  dayIndex: number;
  stopIndex: number;
  placeName: string;
  onReported: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason>('closed');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState(false);

  async function handleSend() {
    setSending(true);
    setError(null);
    try {
      await reportStop(planId, { dayIndex, stopIndex, reason, note });
      setSent(true);
      setOpen(false);
      setNote('');
      onReported();
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  }

  if (!open) {
    return (
      <div className="stop-report-row">
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() => {
            setOpen(true);
            setSent(false);
          }}
        >
          Báo lỗi điểm dừng
        </button>
        {sent && (
          <span className="muted-note" role="status">
            Đã gửi báo lỗi. Nhóm vận hành xem được cùng log của lượt chạy.
          </span>
        )}
      </div>
    );
  }

  const idBase = `report-${String(dayIndex)}-${String(stopIndex)}`;
  return (
    <fieldset className="stop-report-form plain-fieldset" disabled={sending}>
      <legend>Báo lỗi tại {placeName}</legend>
      <div className="field">
        <label htmlFor={`${idBase}-reason`}>Lý do</label>
        <select
          id={`${idBase}-reason`}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value as ReportReason);
          }}
        >
          {REASONS.map((value) => (
            <option key={value} value={value}>
              {REPORT_REASON_LABELS[value]}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${idBase}-note`}>Ghi chú (tùy chọn, tối đa 500 ký tự)</label>
        <textarea
          id={`${idBase}-note`}
          rows={2}
          maxLength={500}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </div>
      {error !== null && <ProblemBanner error={error} />}
      <div className="form-actions">
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() => {
            setOpen(false);
          }}
        >
          Hủy
        </button>
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => {
            void handleSend();
          }}
        >
          {sending ? 'Đang gửi...' : 'Gửi báo lỗi'}
        </button>
      </div>
    </fieldset>
  );
}

/** The reports of one plan, oldest first. `version` changes after the user sends a report. */
export function PlanReportList({
  planId,
  version,
  memberNameById,
  placeMap,
}: {
  planId: string;
  version: number;
  memberNameById: ReadonlyMap<string, string>;
  placeMap: ReadonlyMap<string, PlaceDetail>;
}) {
  const key = `${planId}:${String(version)}`;
  const [answer, setAnswer] = useState<{ key: string; items: StopReport[] | null }>({
    key: '',
    items: null,
  });
  useEffect(() => {
    const controller = new AbortController();
    listPlanReports(planId, controller.signal)
      .then((items) => {
        setAnswer({ key, items });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAnswer({ key, items: [] });
      });
    return () => {
      controller.abort();
    };
  }, [key, planId]);
  const items = answer.key === key ? answer.items : null;
  if (items === null || items.length === 0) return null;
  return (
    <section className="plan-reports" aria-label="Báo lỗi của lịch trình">
      <h3>Báo lỗi của lịch trình ({items.length})</h3>
      <ul>
        {items.map((report) => (
          <li key={report.id}>
            <strong>{REPORT_REASON_LABELS[report.reason]}</strong> ·{' '}
            {placeMap.get(report.placeId)?.name ?? report.placeId} ({report.date} {report.arrive}–
            {report.leave}) · {memberNameById.get(report.reporterId) ?? report.reporterId}
            {report.note === null ? '' : `: ${report.note}`}
          </li>
        ))}
      </ul>
    </section>
  );
}
