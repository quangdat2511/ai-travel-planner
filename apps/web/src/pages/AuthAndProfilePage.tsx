import { type SubmitEvent, useState } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { ProblemBanner } from '../components/ProblemBanner.js';
import { ProfileSettings } from './ProfileSettings.js';

export interface AuthAndProfilePageProps {
  onSignedIn?: () => void;
  onForgotPassword?: () => void;
}

export function AuthAndProfilePage({ onSignedIn, onForgotPassword }: AuthAndProfilePageProps) {
  const { status, session, signIn, signUp } = useAuth();
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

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
      onSignedIn?.();
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  if (status === 'authenticated' && session !== null) {
    return (
      <ProfileSettings
        key={session.id}
        account={session}
        onPasswordChanged={() => {
          setPassword('');
          setMode('sign-in');
          setError(null);
          setPasswordChanged(true);
        }}
      />
    );
  }

  if (status === 'loading') {
    return (
      <section className="page-section auth-section" aria-busy="true">
        <h1>Hồ sơ cá nhân</h1>
        <p className="card" role="status">
          Đang tải thông tin tài khoản...
        </p>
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
