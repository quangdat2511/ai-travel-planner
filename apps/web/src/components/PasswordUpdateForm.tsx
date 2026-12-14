import { type SubmitEvent, useId, useState } from 'react';
import { ProblemBanner } from './ProblemBanner.js';

interface PasswordUpdateFormProps {
  changing?: boolean;
  submit: (newPassword: string, currentPassword: string) => Promise<void>;
}

export function PasswordUpdateForm({ changing = false, submit }: PasswordUpdateFormProps) {
  const id = useId();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [validation, setValidation] = useState('');
  const [error, setError] = useState<unknown>(null);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const length = Array.from(newPassword).length;
    if (length < 8 || length > 128) {
      setValidation('Mật khẩu mới phải có từ 8 đến 128 ký tự.');
      return;
    }
    if (confirmation !== newPassword) {
      setValidation('Hai mật khẩu mới không khớp.');
      return;
    }
    setValidation('');
    setSubmitting(true);
    try {
      await submit(newPassword, currentPassword);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="card stack-form" onSubmit={(event) => void handleSubmit(event)}>
      {changing && <h2>Đổi mật khẩu</h2>}
      {changing && (
        <div className="field">
          <label htmlFor={`${id}-current`}>Mật khẩu hiện tại</label>
          <input
            id={`${id}-current`}
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(event) => {
              setCurrentPassword(event.target.value);
            }}
          />
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-new`}>Mật khẩu mới</label>
        <input
          id={`${id}-new`}
          type="password"
          autoComplete="new-password"
          aria-describedby={`${id}-hint`}
          required
          value={newPassword}
          onChange={(event) => {
            setNewPassword(event.target.value);
          }}
        />
        <small id={`${id}-hint`}>Từ 8 đến 128 ký tự.</small>
      </div>
      <div className="field">
        <label htmlFor={`${id}-confirmation`}>Nhập lại mật khẩu mới</label>
        <input
          id={`${id}-confirmation`}
          type="password"
          autoComplete="new-password"
          required
          value={confirmation}
          onChange={(event) => {
            setConfirmation(event.target.value);
          }}
        />
      </div>
      {validation !== '' && (
        <p className="problem-banner" role="alert">
          {validation}
        </p>
      )}
      <ProblemBanner error={error} />
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={submitting}>
          {submitting ? 'Đang lưu...' : changing ? 'Đổi mật khẩu' : 'Đặt lại mật khẩu'}
        </button>
      </div>
    </form>
  );
}
