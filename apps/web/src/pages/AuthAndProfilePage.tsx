import { type SubmitEvent, useState } from 'react';
import { INTEREST_OPTIONS } from '../api/auth.js';
import { useAuth } from '../auth/useAuth.js';
import { PasswordUpdateForm } from '../components/PasswordUpdateForm.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export interface AuthAndProfilePageProps {
  onSignedIn?: () => void;
  onForgotPassword?: () => void;
}

function DisplayNameForm({
  displayName,
  onSave,
}: {
  displayName: string;
  onSave: (displayName: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [invalidLength, setInvalidLength] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft === null || saving) return;
    const name = draft.trim();
    if (name === '' || Array.from(name).length > 60) {
      setInvalidLength(true);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave(name);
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
      <div className="field">
        <label htmlFor="profile-display-name">Tên hiển thị</label>
        <input
          id="profile-display-name"
          autoComplete="nickname"
          required
          disabled={saving}
          aria-invalid={invalidLength}
          aria-describedby="profile-display-name-hint"
          value={draft ?? displayName}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalidLength(false);
            setSaved(false);
            setError(null);
          }}
        />
        <small id="profile-display-name-hint">Từ 1 đến 60 ký tự.</small>
      </div>
      {invalidLength && (
        <p className="problem-banner" role="alert">
          Hãy nhập tên từ 1 đến 60 ký tự.
        </p>
      )}
      <ProblemBanner error={error} />
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={saving || draft === null}>
          {saving ? 'Đang lưu tên...' : 'Lưu tên hiển thị'}
        </button>
        {saved && (
          <span className="status-ok" role="status">
            Đã lưu tên hiển thị.
          </span>
        )}
      </div>
    </form>
  );
}

export function AuthAndProfilePage({ onSignedIn, onForgotPassword }: AuthAndProfilePageProps) {
  const { status, session, signIn, signUp, updateInterests, updateDisplayName, changePassword } =
    useAuth();
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [draftInterests, setDraftInterests] = useState<string[] | null>(null);
  const [savingInterests, setSavingInterests] = useState(false);
  const [interestsSaved, setInterestsSaved] = useState(false);

  const selectedInterests = draftInterests ?? session?.interests ?? [];

  async function handleAuthSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'sign-in') {
        await signIn({ email, password });
      } else {
        await signUp({ email, password, displayName });
      }
      setPassword('');
      setPasswordChanged(false);
      setDraftInterests(null);
      onSignedIn?.();
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  function toggleInterest(value: string) {
    setInterestsSaved(false);
    const current = draftInterests ?? session?.interests ?? [];
    setDraftInterests(
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  }

  async function handleSaveInterests(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setInterestsSaved(false);
    setSavingInterests(true);
    try {
      await updateInterests(selectedInterests);
      setDraftInterests(null);
      setInterestsSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setSavingInterests(false);
    }
  }

  if (status === 'authenticated' && session !== null) {
    return (
      <section className="page-section" aria-labelledby="profile-heading">
        <h1 id="profile-heading">Hồ sơ cá nhân &amp; Sở thích</h1>

        <div className="card profile-summary">
          <dl className="info-list">
            <div>
              <dt>Email</dt>
              <dd>{session.email}</dd>
            </div>
            <div>
              <dt>Vai trò</dt>
              <dd>{session.role}</dd>
            </div>
          </dl>
          <DisplayNameForm
            key={session.id}
            displayName={session.displayName}
            onSave={updateDisplayName}
          />
        </div>

        <ProblemBanner error={error} />

        <form className="card" onSubmit={(event) => void handleSaveInterests(event)}>
          <h2>Sở thích du lịch</h2>
          <p className="muted-text">
            Chọn các chủ đề bạn quan tâm để gợi ý lịch trình phù hợp hơn.
          </p>

          <div className="interest-grid">
            {INTEREST_OPTIONS.map((option) => {
              const checked = selectedInterests.includes(option.value);
              return (
                <label key={option.value} className="checkbox-chip">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      toggleInterest(option.value);
                    }}
                  />
                  <span>{option.label}</span>
                </label>
              );
            })}
          </div>

          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={savingInterests}>
              {savingInterests ? 'Đang lưu...' : 'Lưu sở thích'}
            </button>
            {interestsSaved && <span className="status-ok">Đã lưu sở thích thành công.</span>}
          </div>
        </form>
        <PasswordUpdateForm
          changing
          submit={async (newPassword, currentPassword) => {
            await changePassword(currentPassword, newPassword);
            setPassword('');
            setMode('sign-in');
            setError(null);
            setPasswordChanged(true);
          }}
        />
      </section>
    );
  }

  return (
    <section className="page-section auth-section" aria-labelledby="auth-heading">
      <h1 id="auth-heading">{mode === 'sign-in' ? 'Đăng nhập' : 'Đăng ký tài khoản'}</h1>
      {passwordChanged && (
        <p className="status-ok" role="status">
          Đã đổi mật khẩu. Hãy đăng nhập lại bằng mật khẩu mới.
        </p>
      )}

      <div className="tab-row" role="tablist" aria-label="Chế độ tài khoản">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'sign-in'}
          className={mode === 'sign-in' ? 'tab-btn active' : 'tab-btn'}
          onClick={() => {
            setMode('sign-in');
            setError(null);
          }}
        >
          Đăng nhập
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'sign-up'}
          className={mode === 'sign-up' ? 'tab-btn active' : 'tab-btn'}
          onClick={() => {
            setMode('sign-up');
            setError(null);
          }}
        >
          Đăng ký
        </button>
      </div>

      <ProblemBanner error={error} />

      <form className="card stack-form" onSubmit={(event) => void handleAuthSubmit(event)}>
        {mode === 'sign-up' && (
          <div className="field">
            <label htmlFor="auth-display-name">Tên hiển thị</label>
            <input
              id="auth-display-name"
              type="text"
              required
              minLength={1}
              maxLength={60}
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
              }}
              placeholder="Ví dụ: An"
            />
          </div>
        )}

        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            type="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
            placeholder="an@example.com"
          />
        </div>

        <div className="field">
          <label htmlFor="auth-password">Mật khẩu</label>
          <input
            id="auth-password"
            type="password"
            required
            minLength={mode === 'sign-up' ? 8 : 1}
            maxLength={128}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
            placeholder={mode === 'sign-up' ? 'Ít nhất 8 ký tự' : 'Nhập mật khẩu'}
          />
        </div>

        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? 'Đang xử lý...' : mode === 'sign-in' ? 'Đăng nhập' : 'Tạo tài khoản'}
          </button>
        </div>
      </form>
      {mode === 'sign-in' && (
        <div className="form-actions">
          <a
            href="/forgot-password"
            onClick={(event) => {
              if (
                onForgotPassword === undefined ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              onForgotPassword();
            }}
          >
            Quên mật khẩu?
          </a>
        </div>
      )}
    </section>
  );
}
