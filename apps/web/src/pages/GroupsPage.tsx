import {
  CheckIcon,
  CopyIcon,
  LinkSimpleIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparkleIcon,
  UsersThreeIcon,
  WalletIcon,
} from '@phosphor-icons/react';
import { type SubmitEvent, useCallback, useEffect, useState } from 'react';
import {
  createGroup,
  createInvite,
  getGroup,
  type Group,
  type GroupInvite,
  listGroups,
  setSpendingCap,
  updateGroup,
} from '../api/groups.js';
import { formatVnd } from '../api/places.js';
import { useAuth } from '../auth/useAuth.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

const SELECTED_GROUP_STORAGE_KEY = 'atp:selected-group-id';

function readPersistedGroupId(): string | null {
  if (typeof window === 'undefined') return null;
  const fromQuery = new URLSearchParams(window.location.search).get('group');
  if (fromQuery !== null && fromQuery.trim() !== '') return fromQuery;
  try {
    const fromStorage = window.sessionStorage.getItem(SELECTED_GROUP_STORAGE_KEY);
    return fromStorage !== null && fromStorage.trim() !== '' ? fromStorage : null;
  } catch {
    return null;
  }
}

function persistGroupId(groupId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (groupId === null) {
      window.sessionStorage.removeItem(SELECTED_GROUP_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SELECTED_GROUP_STORAGE_KEY, groupId);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  if (window.location.pathname === '/groups') {
    const params = new URLSearchParams(window.location.search);
    if (groupId === null) {
      params.delete('group');
    } else {
      params.set('group', groupId);
    }
    const query = params.toString();
    const nextUrl =
      query === '' ? window.location.pathname : `${window.location.pathname}?${query}`;
    window.history.replaceState(null, '', nextUrl);
  }
}

export interface GroupsPageProps {
  initialGroupId?: string | null;
  onGoToAuth: () => void;
  onPlanGroup?: (groupId: string) => void;
}

function parseOptionalVnd(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return NaN;
  return Math.trunc(parsed);
}

export function GroupsPage({ initialGroupId = null, onGoToAuth, onPlanGroup }: GroupsPageProps) {
  const { status, session } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<Group | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const [newName, setNewName] = useState('');
  const [newBudget, setNewBudget] = useState('');
  const [creating, setCreating] = useState(false);

  const [editName, setEditName] = useState('');
  const [editBudget, setEditBudget] = useState('');
  const [updatingGroup, setUpdatingGroup] = useState(false);

  const [invite, setInvite] = useState<GroupInvite | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [creatingInvite, setCreatingInvite] = useState(false);

  const [myCapInput, setMyCapInput] = useState('');
  const [savingCap, setSavingCap] = useState(false);
  const [capSaved, setCapSaved] = useState(false);
  const groupActionPending = loading || creating || updatingGroup || creatingInvite || savingCap;

  const syncSelectedGroup = useCallback(
    (group: Group | null) => {
      setSelectedGroup(group);
      persistGroupId(group?.id ?? null);
      setInvite(null);
      setCopiedInvite(false);
      setCapSaved(false);
      if (group !== null) {
        setEditName(group.name);
        setEditBudget(group.budgetVnd === null ? '' : String(group.budgetVnd));
        const mine = group.members.find((member) => member.userId === session?.id);
        setMyCapInput(
          mine?.spendingCapVnd === null || mine?.spendingCapVnd === undefined
            ? ''
            : String(mine.spendingCapVnd),
        );
      }
    },
    [session?.id],
  );

  useEffect(() => {
    if (status !== 'authenticated') return;
    const controller = new AbortController();
    void listGroups(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setGroups(items);
        const preferredId = initialGroupId ?? readPersistedGroupId();
        const found =
          preferredId === null
            ? (items[0] ?? null)
            : (items.find((g) => g.id === preferredId) ?? items[0] ?? null);
        syncSelectedGroup(found);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [status, initialGroupId, syncSelectedGroup]);

  async function handleCreateGroup(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const budgetVnd = parseOptionalVnd(newBudget);
      const created = await createGroup({
        name: newName,
        ...(budgetVnd === null ? {} : { budgetVnd }),
      });
      setNewName('');
      setNewBudget('');
      setGroups((prev) => [...prev, created]);
      syncSelectedGroup(created);
    } catch (err) {
      setError(err);
    } finally {
      setCreating(false);
    }
  }

  async function handleSelectGroup(groupId: string) {
    setError(null);
    setLoading(true);
    try {
      const detail = await getGroup(groupId);
      syncSelectedGroup(detail);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  async function handleUpdateGroup(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedGroup === null) return;
    setError(null);
    setUpdatingGroup(true);
    try {
      const budgetVnd = parseOptionalVnd(editBudget);
      const updated = await updateGroup(selectedGroup.id, {
        name: editName,
        budgetVnd,
      });
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      syncSelectedGroup(updated);
    } catch (err) {
      setError(err);
    } finally {
      setUpdatingGroup(false);
    }
  }

  async function handleCreateInvite() {
    if (selectedGroup === null) return;
    setError(null);
    setCopiedInvite(false);
    setCreatingInvite(true);
    try {
      const created = await createInvite(selectedGroup.id);
      setInvite(created);
    } catch (err) {
      setError(err);
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyInvite(inviteUrl: string) {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
    } catch {
      setCopiedInvite(false);
    }
  }

  async function handleSaveMyCap(capValue: number | null) {
    if (selectedGroup === null || session === null) return;
    setError(null);
    setCapSaved(false);
    setSavingCap(true);
    try {
      const updatedMember = await setSpendingCap(selectedGroup.id, session.id, capValue);
      const updatedGroup: Group = {
        ...selectedGroup,
        members: selectedGroup.members.map((m) =>
          m.userId === updatedMember.userId ? updatedMember : m,
        ),
      };
      setGroups((prev) => prev.map((g) => (g.id === updatedGroup.id ? updatedGroup : g)));
      syncSelectedGroup(updatedGroup);
      setCapSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setSavingCap(false);
    }
  }

  if (status !== 'authenticated' || session === null) {
    return (
      <section className="page-section" aria-labelledby="groups-heading">
        <h1 id="groups-heading">Nhóm đi cùng &amp; Mức trần chi tiêu</h1>
        <div className="card">
          <p>Bạn cần đăng nhập để tạo nhóm, mời bạn bè và đặt mức trần chi tiêu cá nhân.</p>
          <button type="button" className="btn-primary" onClick={onGoToAuth}>
            Đăng nhập hoặc Đăng ký
          </button>
        </div>
      </section>
    );
  }

  const inviteUrl =
    invite === null ? null : `${window.location.origin}/join/${encodeURIComponent(invite.token)}`;
  const isOwner = selectedGroup !== null && selectedGroup.ownerId === session.id;
  const memberCaps =
    selectedGroup?.members
      .map((member) => member.spendingCapVnd)
      .filter((value): value is number => value !== null) ?? [];
  const totalMemberCapsVnd =
    memberCaps.length > 0 ? memberCaps.reduce((sum, value) => sum + value, 0) : null;
  const lowestMemberCapVnd = memberCaps.length > 0 ? Math.min(...memberCaps) : null;

  return (
    <section className="page-section" aria-labelledby="groups-heading">
      <header className="page-heading">
        <h1 id="groups-heading">Nhóm đi cùng</h1>
        <p>Quản lý thành viên, ngân sách chung và mức chi tiêu của mỗi người.</p>
      </header>

      <ProblemBanner error={error} />

      <div className="groups-layout">
        <div className="groups-sidebar">
          <details className="card group-create-panel" open={groups.length === 0}>
            <summary>
              <PlusIcon size={16} weight="bold" aria-hidden="true" />
              <span>Tạo nhóm mới</span>
            </summary>
            <form className="stack-form" onSubmit={(event) => void handleCreateGroup(event)}>
              <div className="field">
                <label htmlFor="new-group-name">Tên nhóm</label>
                <input
                  id="new-group-name"
                  type="text"
                  required
                  minLength={1}
                  maxLength={60}
                  value={newName}
                  onChange={(event) => {
                    setNewName(event.target.value);
                  }}
                  placeholder="Ví dụ: Cuối tuần ở Sài Gòn"
                />
              </div>
              <div className="field">
                <label htmlFor="new-group-budget">Ngân sách tổng của nhóm (VND, tùy chọn)</label>
                <input
                  id="new-group-budget"
                  type="number"
                  min={0}
                  max={1000000000}
                  step={1}
                  value={newBudget}
                  onChange={(event) => {
                    setNewBudget(event.target.value);
                  }}
                  placeholder="Ví dụ: 6000000"
                />
              </div>
              <button type="submit" className="btn-primary" disabled={groupActionPending}>
                {creating ? 'Đang tạo...' : 'Tạo nhóm'}
              </button>
            </form>
          </details>

          <div className="card">
            <h2>Nhóm của bạn</h2>
            {loading && groups.length === 0 ? (
              <p className="muted-text" role="status">
                Đang tải danh sách nhóm...
              </p>
            ) : groups.length === 0 ? (
              <p className="muted-text">Bạn chưa tham gia nhóm nào.</p>
            ) : (
              <ul className="group-list">
                {groups.map((group) => (
                  <li key={group.id}>
                    <button
                      type="button"
                      className={
                        selectedGroup?.id === group.id ? 'group-item-btn active' : 'group-item-btn'
                      }
                      aria-pressed={selectedGroup?.id === group.id}
                      disabled={groupActionPending}
                      onClick={() => {
                        void handleSelectGroup(group.id);
                      }}
                    >
                      <span>{group.name}</span>
                      <span className="muted-text">
                        {group.budgetVnd === null ? 'Chưa đặt tổng' : formatVnd(group.budgetVnd)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="groups-main">
          {selectedGroup === null ? (
            <div className="card">
              <p className="muted-text">Chọn hoặc tạo một nhóm để xem chi tiết.</p>
            </div>
          ) : (
            <div className="detail-stack">
              <div className="card">
                <header className="step-header">
                  <div>
                    <h2>{selectedGroup.name}</h2>
                    <p className="muted-text">
                      {selectedGroup.members.length} thành viên trong nhóm
                    </p>
                  </div>
                  {onPlanGroup !== undefined && (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={groupActionPending}
                      onClick={() => {
                        onPlanGroup(selectedGroup.id);
                      }}
                    >
                      <SparkleIcon size={16} weight="regular" aria-hidden="true" />
                      <span>Lập kế hoạch với nhóm</span>
                    </button>
                  )}
                </header>
                <div className="bento-metrics" aria-label="Tổng quan ngân sách và mức trần nhóm">
                  <div className="bento-metric-tile">
                    <p className="bento-metric-budget">
                      <WalletIcon size={15} weight="regular" aria-hidden="true" />
                      Ngân sách tổng:{' '}
                      <strong className="bento-metric-value">
                        {selectedGroup.budgetVnd === null
                          ? 'Chưa đặt'
                          : formatVnd(selectedGroup.budgetVnd)}
                      </strong>
                    </p>
                    <span className="bento-metric-hint">Mức chi dự kiến của cả nhóm</span>
                  </div>
                  <div className="bento-metric-tile">
                    <span className="bento-metric-label">
                      <UsersThreeIcon size={15} weight="regular" aria-hidden="true" />
                      <span>Tổng mức trần thành viên</span>
                    </span>
                    <strong className="bento-metric-value">
                      {totalMemberCapsVnd === null ? 'Chưa đặt' : formatVnd(totalMemberCapsVnd)}
                    </strong>
                    <span className="bento-metric-hint">
                      {memberCaps.length}/{selectedGroup.members.length} thành viên đã đặt mức trần
                    </span>
                  </div>
                  <div className="bento-metric-tile bento-metric-tile-accent">
                    <span className="bento-metric-label">
                      <ShieldCheckIcon size={15} weight="regular" aria-hidden="true" />
                      <span>Trần chi tiêu / người (thấp nhất)</span>
                    </span>
                    <strong className="bento-metric-value">
                      {lowestMemberCapVnd === null
                        ? 'Chưa giới hạn'
                        : formatVnd(lowestMemberCapVnd)}
                    </strong>
                    <span className="bento-metric-hint">
                      Ngưỡng kiểm tra tự động V4 cho mỗi người
                    </span>
                  </div>
                </div>

                {isOwner && (
                  <form
                    className="stack-form sub-panel"
                    onSubmit={(event) => void handleUpdateGroup(event)}
                  >
                    <h3>Cập nhật thông tin nhóm (Chủ nhóm)</h3>
                    <div className="filter-grid">
                      <div className="field">
                        <label htmlFor="edit-group-name">Tên nhóm</label>
                        <input
                          id="edit-group-name"
                          type="text"
                          required
                          minLength={1}
                          maxLength={60}
                          value={editName}
                          onChange={(event) => {
                            setEditName(event.target.value);
                          }}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="edit-group-budget">Ngân sách tổng (VND)</label>
                        <input
                          id="edit-group-budget"
                          type="number"
                          min={0}
                          max={1000000000}
                          step={1}
                          value={editBudget}
                          onChange={(event) => {
                            setEditBudget(event.target.value);
                          }}
                          placeholder="Để trống nếu chưa đặt"
                        />
                      </div>
                    </div>
                    <div className="form-actions">
                      <button type="submit" className="btn-secondary" disabled={groupActionPending}>
                        {updatingGroup ? 'Đang lưu...' : 'Lưu ngân sách nhóm'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              <div className="card">
                <h3>Mời thành viên</h3>
                <p className="muted-text">
                  Thành viên có thể gửi liên kết mời cho bạn bè. Liên kết hết hạn sau 7 ngày.
                </p>
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={groupActionPending}
                    onClick={() => {
                      void handleCreateInvite();
                    }}
                  >
                    <LinkSimpleIcon size={16} weight="regular" aria-hidden="true" />
                    <span>{creatingInvite ? 'Đang tạo link...' : 'Tạo link mời'}</span>
                  </button>
                </div>
                {inviteUrl !== null && (
                  <div className="invite-box">
                    <label htmlFor="invite-link-input">Link mời tham gia nhóm</label>
                    <div className="invite-row">
                      <input id="invite-link-input" type="text" readOnly value={inviteUrl} />
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          void handleCopyInvite(inviteUrl);
                        }}
                      >
                        {copiedInvite ? (
                          <CheckIcon size={16} weight="bold" aria-hidden="true" />
                        ) : (
                          <CopyIcon size={16} weight="regular" aria-hidden="true" />
                        )}
                        <span>{copiedInvite ? 'Đã sao chép' : 'Sao chép link mời'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="card">
                <h3>Thành viên &amp; Mức trần chi tiêu</h3>
                <p className="muted-text">Mỗi thành viên tự đặt mức trần chi tiêu của mình.</p>
                <ul className="member-list">
                  {selectedGroup.members.map((member) => {
                    const isMe = member.userId === session.id;
                    return (
                      <li key={member.userId} className="member-row">
                        <div className="member-info">
                          <span className="member-avatar" aria-hidden="true">
                            {Array.from(member.displayName.trim())[0]?.toLocaleUpperCase('vi-VN') ??
                              '?'}
                          </span>
                          <strong>{member.displayName}</strong>
                          {member.isOwner && <span className="badge">Chủ nhóm</span>}
                          {isMe && <span className="badge badge-muted">Bạn</span>}
                          <div className="muted-text">
                            Mức trần:{' '}
                            {member.spendingCapVnd === null
                              ? 'Chưa đặt'
                              : formatVnd(member.spendingCapVnd)}
                          </div>
                        </div>

                        {isMe && (
                          <form
                            className="cap-form"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void handleSaveMyCap(parseOptionalVnd(myCapInput));
                            }}
                          >
                            <label htmlFor="my-spending-cap">Mức trần của bạn (VND)</label>
                            <div className="cap-input-row">
                              <input
                                id="my-spending-cap"
                                type="number"
                                min={0}
                                max={1000000000}
                                step={1}
                                value={myCapInput}
                                onChange={(event) => {
                                  setMyCapInput(event.target.value);
                                  setCapSaved(false);
                                }}
                                placeholder="Ví dụ: 1500000"
                              />
                              <button
                                type="submit"
                                className="btn-primary"
                                disabled={groupActionPending}
                              >
                                {savingCap ? 'Đang lưu...' : 'Lưu mức trần'}
                              </button>
                              <button
                                type="button"
                                className="btn-secondary"
                                disabled={groupActionPending}
                                onClick={() => {
                                  setMyCapInput('');
                                  void handleSaveMyCap(null);
                                }}
                              >
                                Xóa mức trần
                              </button>
                            </div>
                            {capSaved && (
                              <span className="status-ok" role="status">
                                Đã cập nhật mức trần.
                              </span>
                            )}
                          </form>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
