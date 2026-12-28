import { type SubmitEvent, useCallback, useEffect, useState } from 'react';
import { INTEREST_OPTIONS } from '../api/auth.js';
import {
  type BlockedCompanion,
  blockCompanion,
  COMPANION_REPORT_REASON_LABELS,
  type CompanionMatch,
  type CompanionReportReason,
  getCompanionSettings,
  listBlockedCompanions,
  listCompanions,
  reportCompanion,
  unblockCompanion,
  updateCompanionSettings,
} from '../api/companions.js';
import { useAuth } from '../auth/useAuth.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export interface CompanionsPageProps {
  onGoToAuth: () => void;
}

const INTEREST_LABELS = new Map<string, string>(
  INTEREST_OPTIONS.map((option) => [option.value, option.label]),
);

const REPORT_REASONS: CompanionReportReason[] = [
  'spam',
  'harassment',
  'inappropriate',
  'fake_profile',
  'other',
];

export function CompanionsPage({ onGoToAuth }: CompanionsPageProps) {
  const { status, session } = useAuth();
  const [optIn, setOptIn] = useState(false);
  const [companions, setCompanions] = useState<CompanionMatch[]>([]);
  const [blocks, setBlocks] = useState<BlockedCompanion[]>([]);
  const [reloading, setReloading] = useState(false);
  const [loadedForUserId, setLoadedForUserId] = useState<string | null>(null);
  const [savingOptIn, setSavingOptIn] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [reportingUserId, setReportingUserId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState<CompanionReportReason>('spam');
  const [reportNote, setReportNote] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const userId = session?.id ?? null;
  // True until the first answer for this account, also when that answer is an error.
  const firstLoad = loadedForUserId !== userId;
  const loading = reloading || firstLoad;

  const fetchAll = useCallback(async (signal?: AbortSignal) => {
    const [settings, items, blocked] = await Promise.all([
      getCompanionSettings(signal),
      listCompanions(signal),
      listBlockedCompanions(signal),
    ]);
    if (signal?.aborted) return;
    setOptIn(settings.optIn);
    setCompanions(items);
    setBlocks(blocked);
  }, []);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      setReloading(true);
      setError(null);
      try {
        await fetchAll(signal);
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
      } finally {
        if (!signal?.aborted) setReloading(false);
      }
    },
    [fetchAll],
  );

  useEffect(() => {
    if (status !== 'authenticated' || userId === null) return;
    const controller = new AbortController();
    void Promise.all([
      getCompanionSettings(controller.signal),
      listCompanions(controller.signal),
      listBlockedCompanions(controller.signal),
    ])
      .then(([settings, items, blocked]) => {
        if (controller.signal.aborted) return;
        setOptIn(settings.optIn);
        setCompanions(items);
        setBlocks(blocked);
        setLoadedForUserId(userId);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
        setLoadedForUserId(userId);
      });
    return () => {
      controller.abort();
    };
  }, [status, userId]);

  async function toggleOptIn(nextOptIn: boolean) {
    setSavingOptIn(true);
    setError(null);
    setStatusMessage(null);
    try {
      const updated = await updateCompanionSettings(nextOptIn);
      setOptIn(updated.optIn);
      setStatusMessage(
        updated.optIn
          ? 'Đã bật hiển thị tìm bạn đồng hành.'
          : 'Đã tắt hiển thị hồ sơ tìm bạn đồng hành.',
      );
    } catch (err) {
      setError(err);
    } finally {
      setSavingOptIn(false);
    }
  }

  async function handleBlock(userId: string) {
    setBusyUserId(userId);
    setError(null);
    setStatusMessage(null);
    try {
      await blockCompanion(userId);
      if (reportingUserId === userId) {
        setReportingUserId(null);
        setReportNote('');
      }
      setStatusMessage('Đã chặn người dùng khỏi danh sách bạn đồng hành.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleUnblock(userId: string) {
    setBusyUserId(userId);
    setError(null);
    setStatusMessage(null);
    try {
      await unblockCompanion(userId);
      setStatusMessage('Đã bỏ chặn người dùng.');
      await loadAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusyUserId(null);
    }
  }

  async function submitReport(event: SubmitEvent<HTMLFormElement>, userId: string) {
    event.preventDefault();
    setBusyUserId(userId);
    setError(null);
    setStatusMessage(null);
    try {
      await reportCompanion(userId, { reason: reportReason, note: reportNote });
      setReportingUserId(null);
      setReportNote('');
      setReportReason('spam');
      setStatusMessage('Đã gửi báo cáo người dùng.');
    } catch (err) {
      setError(err);
    } finally {
      setBusyUserId(null);
    }
  }

  if (status === 'loading') {
    return (
      <section className="page-section">
        <p>Đang kiểm tra phiên đăng nhập...</p>
      </section>
    );
  }

  if (status !== 'authenticated' || session === null) {
    return (
      <section className="page-section card">
        <h1>Tìm bạn đồng hành</h1>
        <p>
          Đăng nhập để bật hiển thị hồ sơ, xem điểm ghép AI theo sở thích và quản lý chặn/báo cáo.
        </p>
        <button type="button" className="btn-primary" onClick={onGoToAuth}>
          Đăng nhập hoặc đăng ký
        </button>
      </section>
    );
  }

  return (
    <div className="stack-lg">
      <section className="page-section card">
        <div className="section-header">
          <div>
            <h1>Tìm bạn đồng hành</h1>
            <p className="muted">
              Chỉ những người đã bật opt-in mới xuất hiện. AI chỉ nhận sở thích của bạn để tính điểm
              ghép, không bao giờ nhận tên hay email.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading}
            onClick={() => {
              void loadAll();
            }}
          >
            {loading ? 'Đang tải...' : 'Làm mới'}
          </button>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={optIn}
            disabled={savingOptIn || firstLoad}
            onChange={(event) => {
              void toggleOptIn(event.target.checked);
            }}
          />
          <span>Cho phép người khác nhìn thấy tôi trong danh sách tìm bạn đồng hành (opt-in)</span>
        </label>

        {session.interests.length === 0 && (
          <p className="muted">
            Bạn chưa chọn sở thích nào.{' '}
            <a
              href="/account"
              onClick={(e) => {
                e.preventDefault();
                onGoToAuth();
              }}
            >
              Cập nhật sở thích trong Hồ sơ
            </a>{' '}
            để điểm ghép chính xác hơn.
          </p>
        )}

        <ProblemBanner error={error} />
        {statusMessage !== null && (
          <p className="status-ok" role="status">
            {statusMessage}
          </p>
        )}
      </section>

      <section className="page-section card">
        <h2>Gợi ý bạn đồng hành{firstLoad ? '' : ` (${String(companions.length)})`}</h2>
        {firstLoad || (loading && companions.length === 0) ? (
          <p>Đang tính điểm ghép...</p>
        ) : companions.length === 0 ? (
          <p className="muted">Hiện chưa có bạn đồng hành nào phù hợp đã bật opt-in.</p>
        ) : (
          <ul className="stack-md" style={{ listStyle: 'none', padding: 0 }}>
            {companions.map((person) => {
              const isBusy = busyUserId === person.userId;
              const isReporting = reportingUserId === person.userId;
              return (
                <li key={person.userId} className="card" style={{ padding: '1rem' }}>
                  <div className="section-header">
                    <div>
                      <strong>{person.displayName}</strong>
                      <div className="muted">
                        Điểm ghép: <strong>{person.matchScore}/100</strong> (
                        {person.matchSource === 'ai' ? 'AI' : 'Theo sở thích'})
                      </div>
                    </div>
                    <div className="form-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={isBusy}
                        onClick={() => {
                          setReportingUserId(isReporting ? null : person.userId);
                        }}
                      >
                        {isReporting ? 'Đóng báo cáo' : 'Báo cáo'}
                      </button>
                      <button
                        type="button"
                        className="btn-quiet"
                        disabled={isBusy}
                        onClick={() => {
                          void handleBlock(person.userId);
                        }}
                      >
                        Chặn
                      </button>
                    </div>
                  </div>
                  <p>{person.matchReason}</p>
                  <p className="muted">
                    Sở thích:{' '}
                    {person.interests.length === 0
                      ? 'Chưa cập nhật'
                      : person.interests
                          .map((interest) => INTEREST_LABELS.get(interest) ?? interest)
                          .join(', ')}
                  </p>

                  {isReporting && (
                    <form
                      className="stack-form"
                      style={{ marginTop: '0.75rem' }}
                      onSubmit={(event) => {
                        void submitReport(event, person.userId);
                      }}
                    >
                      <div className="field">
                        <label htmlFor={`report-reason-${person.userId}`}>Lý do báo cáo</label>
                        <select
                          id={`report-reason-${person.userId}`}
                          value={reportReason}
                          disabled={isBusy}
                          onChange={(event) => {
                            setReportReason(event.target.value as CompanionReportReason);
                          }}
                        >
                          {REPORT_REASONS.map((reason) => (
                            <option key={reason} value={reason}>
                              {COMPANION_REPORT_REASON_LABELS[reason]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor={`report-note-${person.userId}`}>Ghi chú (tùy chọn)</label>
                        <textarea
                          id={`report-note-${person.userId}`}
                          rows={2}
                          maxLength={500}
                          disabled={isBusy}
                          value={reportNote}
                          onChange={(event) => {
                            setReportNote(event.target.value);
                          }}
                        />
                      </div>
                      <div className="form-actions">
                        <button type="submit" className="btn-primary" disabled={isBusy}>
                          {isBusy ? 'Đang gửi...' : 'Gửi báo cáo'}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="page-section card">
        <h2>Danh sách đã chặn{firstLoad ? '' : ` (${String(blocks.length)})`}</h2>
        {firstLoad ? (
          <p>Đang tải danh sách đã chặn...</p>
        ) : blocks.length === 0 ? (
          <p className="muted">Bạn chưa chặn ai.</p>
        ) : (
          <ul className="stack-md" style={{ listStyle: 'none', padding: 0 }}>
            {blocks.map((blocked) => (
              <li key={blocked.userId} className="section-header">
                <span>{blocked.displayName}</span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busyUserId === blocked.userId}
                  onClick={() => {
                    void handleUnblock(blocked.userId);
                  }}
                >
                  Bỏ chặn
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
