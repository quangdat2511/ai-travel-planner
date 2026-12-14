import { type SubmitEvent, useLayoutEffect, useState } from 'react';
import { requestPasswordReset, resetAccountPassword } from '../api/auth.js';
import { useAuth } from '../auth/useAuth.js';
import { PasswordUpdateForm } from '../components/PasswordUpdateForm.js';
import { ProblemBanner } from '../components/ProblemBanner.js';

export function ForgotPasswordPage({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function sendLink(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await requestPasswordReset(email);
      setAccepted(true);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="page-section auth-section" aria-labelledby="recovery-heading">
      <h1 id="recovery-heading">Quên mật khẩu</h1>
      {accepted ? (
        <p className="card" role="status">
          Nếu email này đã được đăng ký, bạn sẽ nhận được liên kết đặt lại mật khẩu. Hãy kiểm tra
          hộp thư đến và thư rác.
        </p>
      ) : (
        <form className="card stack-form" onSubmit={(event) => void sendLink(event)}>
          <div className="field">
            <label htmlFor="recovery-email">Email</label>
            <input
              id="recovery-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
          </div>
          <ProblemBanner error={error} />
          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? 'Đang gửi...' : 'Gửi liên kết đặt lại'}
            </button>
          </div>
        </form>
      )}
      <div className="form-actions">
        <button type="button" className="btn-secondary" onClick={onBack}>
          Quay lại đăng nhập
        </button>
      </div>
    </section>
  );
}

export function ResetPasswordPage({
  onBack,
  onRequestLink,
}: {
  onBack: () => void;
  onRequestLink: () => void;
}) {
  const [token, setToken] = useState(() => window.location.hash.slice(1));
  const [completed, setCompleted] = useState(false);
  const { refreshSession } = useAuth();

  useLayoutEffect(() => {
    function removeFragment() {
      if (window.location.hash === '') return;
      window.history.replaceState(null, '', '/reset-password');
    }
    function receiveNewLink() {
      if (window.location.pathname !== '/reset-password' || window.location.hash === '') return;
      setToken(window.location.hash.slice(1));
      setCompleted(false);
      removeFragment();
    }
    removeFragment();
    window.addEventListener('hashchange', receiveNewLink);
    return () => {
      window.removeEventListener('hashchange', receiveNewLink);
    };
  }, []);

  const hasToken = /^[A-Za-z0-9_-]{43}$/.test(token);
  return (
    <section className="page-section auth-section" aria-labelledby="reset-heading">
      <h1 id="reset-heading">Đặt lại mật khẩu</h1>
      {completed ? (
        <p className="card" role="status">
          Đã đặt lại mật khẩu. Bạn có thể đăng nhập bằng mật khẩu mới.
        </p>
      ) : hasToken ? (
        <PasswordUpdateForm
          key={token}
          submit={async (newPassword) => {
            await resetAccountPassword(token, newPassword);
            setToken('');
            setCompleted(true);
            void refreshSession();
          }}
        />
      ) : (
        <p className="card" role="alert">
          Liên kết đặt lại không hợp lệ. Hãy yêu cầu liên kết mới.
        </p>
      )}
      <div className="form-actions">
        {completed ? (
          <button type="button" className="btn-secondary" onClick={onBack}>
            Quay lại đăng nhập
          </button>
        ) : (
          <button type="button" className="btn-secondary" onClick={onRequestLink}>
            Yêu cầu liên kết mới
          </button>
        )}
      </div>
    </section>
  );
}
