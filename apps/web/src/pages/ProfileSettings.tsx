import { type SubmitEvent, useState } from 'react';
import { type AuthSession, INTEREST_OPTIONS } from '../api/auth.js';
import { useAuth } from '../auth/useAuth.js';
import { PasswordUpdateForm } from '../components/PasswordUpdateForm.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

const ROLE_LABELS: Record<AuthSession['role'], string> = {
  traveler: 'Khách du lịch',
  business: 'Doanh nghiệp',
  admin: 'Quản trị viên',
};

function DisplayNameForm({ displayName }: { displayName: string }) {
  const { updateDisplayName } = useAuth();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [invalidLength, setInvalidLength] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const hasChanges = draft !== null && draft.trim() !== displayName;

  function editName(value: string | null) {
    setDraft(value);
    setInvalidLength(false);
    setSaved(false);
    setError(null);
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft === null || !hasChanges || saving) return;
    const name = draft.trim();
    if (name === '' || Array.from(name).length > 60) {
      setInvalidLength(true);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await updateDisplayName(name);
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="stack-form" onSubmit={(event) => void submit(event)}>
      <div className="field profile-name-field">
        <label htmlFor="profile-display-name">Tên hiển thị</label>
        <input
          id="profile-display-name"
          autoComplete="nickname"
          required
          disabled={saving}
          aria-invalid={invalidLength}
          aria-describedby={
            invalidLength ? 'profile-display-name-error' : 'profile-display-name-hint'
          }
          value={draft ?? displayName}
          onChange={(event) => {
            editName(event.target.value);
          }}
        />
        <small id="profile-display-name-hint">Từ 1 đến 60 ký tự.</small>
        {invalidLength && (
          <p id="profile-display-name-error" className="field-error" role="alert">
            Hãy nhập tên từ 1 đến 60 ký tự.
          </p>
        )}
      </div>
      <ProblemBanner error={error} />
      <div className="form-actions profile-actions">
        <button type="submit" className="btn-primary" disabled={saving || !hasChanges}>
          {saving ? 'Đang lưu tên...' : 'Lưu tên hiển thị'}
        </button>
        {draft !== null && draft !== displayName && (
          <button
            type="button"
            className="btn-secondary"
            disabled={saving}
            onClick={() => {
              editName(null);
            }}
          >
            Hủy đổi tên
          </button>
        )}
        {saved && (
          <span className="status-ok" role="status">
            Đã lưu tên hiển thị.
          </span>
        )}
      </div>
    </form>
  );
}

function TravelInterestsForm({ interests }: { interests: string[] }) {
  const { updateInterests } = useAuth();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const selected = draft ?? interests;
  const hasChanges =
    selected.length !== interests.length || selected.some((value) => !interests.includes(value));

  function editInterests(values: string[] | null) {
    setDraft(values);
    setSaved(false);
    setError(null);
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasChanges || saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateInterests(selected);
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="stack-form" onSubmit={(event) => void submit(event)}>
      <div className="profile-section-heading">
        <div>
          <h2 id="profile-interests-heading">Sở thích du lịch</h2>
          <p>Chọn những chủ đề bạn quan tâm để nhận gợi ý lịch trình phù hợp hơn.</p>
        </div>
        <span className="profile-interest-count" aria-live="polite">
          {selected.length} đã chọn
        </span>
      </div>
      <fieldset className="plain-fieldset interest-grid profile-interest-grid" disabled={saving}>
        <legend className="sr-only">Chủ đề du lịch</legend>
        {INTEREST_OPTIONS.map((option) => {
          const checked = selected.includes(option.value);
          return (
            <label key={option.value} className="checkbox-chip">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {
                  editInterests(
                    checked
                      ? selected.filter((value) => value !== option.value)
                      : [...selected, option.value],
                  );
                }}
              />
              <span>{option.label}</span>
            </label>
          );
        })}
      </fieldset>
      <ProblemBanner error={error} />
      <div className="form-actions profile-actions">
        <button type="submit" className="btn-primary" disabled={saving || !hasChanges}>
          {saving ? 'Đang lưu...' : 'Lưu sở thích'}
        </button>
        {hasChanges && (
          <button
            type="button"
            className="btn-secondary"
            disabled={saving}
            onClick={() => {
              editInterests(null);
            }}
          >
            Hủy thay đổi sở thích
          </button>
        )}
        {saved && (
          <span className="status-ok" role="status">
            Đã lưu sở thích thành công.
          </span>
        )}
      </div>
    </form>
  );
}

export function ProfileSettings({
  account,
  onPasswordChanged,
}: {
  account: AuthSession;
  onPasswordChanged: () => void;
}) {
  const { changePassword } = useAuth();
  const initials =
    account.displayName
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => Array.from(word)[0])
      .join('')
      .toLocaleUpperCase('vi') || 'U';

  return (
    <div className="profile-page">
      <header className="profile-hero">
        <h1>Hồ sơ cá nhân</h1>
        <div className="profile-identity">
          <span className="profile-avatar" aria-hidden="true">
            {initials}
          </span>
          <div className="profile-identity-text">
            <p className="profile-name">{account.displayName}</p>
            <dl className="profile-metadata">
              <div>
                <dt className="sr-only">Email</dt>
                <dd>{account.email}</dd>
              </div>
              <div>
                <dt className="sr-only">Vai trò</dt>
                <dd className="profile-role">{ROLE_LABELS[account.role]}</dd>
              </div>
            </dl>
          </div>
        </div>
        <p className="profile-photo-credit">
          <a href="https://commons.wikimedia.org/wiki/File:Saigon_at_Blue_Hour.jpg">
            Radek Kucharski
          </a>
          {' · '}
          <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>
        </p>
      </header>

      <div className="profile-layout">
        <nav className="profile-nav" aria-label="Mục cài đặt hồ sơ">
          <a href="#profile-information">Thông tin cá nhân</a>
          <a href="#profile-interests">Sở thích du lịch</a>
          <a href="#profile-security">Bảo mật</a>
        </nav>

        <div className="profile-panels">
          <section
            className="card profile-panel"
            id="profile-information"
            aria-labelledby="profile-information-heading"
            tabIndex={-1}
          >
            <div className="profile-section-heading">
              <div>
                <h2 id="profile-information-heading">Thông tin cá nhân</h2>
                <p>Thành viên trong nhóm sẽ thấy tên hiển thị này.</p>
              </div>
            </div>
            <DisplayNameForm displayName={account.displayName} />
          </section>

          <section
            className="card profile-panel"
            id="profile-interests"
            aria-labelledby="profile-interests-heading"
            tabIndex={-1}
          >
            <TravelInterestsForm interests={account.interests} />
          </section>

          <section
            className="card profile-panel profile-security"
            id="profile-security"
            aria-labelledby="profile-security-heading"
            tabIndex={-1}
          >
            <div className="profile-section-heading">
              <div>
                <h2 id="profile-security-heading">Đổi mật khẩu</h2>
                <p>Sau khi đổi mật khẩu, bạn sẽ cần đăng nhập lại trên mọi thiết bị.</p>
              </div>
            </div>
            <PasswordUpdateForm
              changing
              submit={async (newPassword, currentPassword) => {
                await changePassword(currentPassword, newPassword);
                onPasswordChanged();
              }}
            />
          </section>
        </div>
      </div>
    </div>
  );
}
