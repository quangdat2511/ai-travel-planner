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
  const [showPasswords, setShowPasswords] = useState(false);
  const [validation, setValidation] = useState('');
  const [error, setError] = useState<unknown>(null);
  const inputType = showPasswords ? 'text' : 'password';

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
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

  function clearFeedback() {
    setValidation('');
    setError(null);
  }

  return (
    <form
      className={changing ? 'stack-form' : 'card stack-form'}
      onSubmit={(event) => void handleSubmit(event)}
    >
      <fieldset className="plain-fieldset password-fields" disabled={submitting}>
        <legend className="sr-only">Mật khẩu</legend>
        {changing && (
          <div className="field profile-current-password">
            <label htmlFor={`${id}-current`}>Mật khẩu hiện tại</label>
            <input
              id={`${id}-current`}
              type={inputType}
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.target.value);
                clearFeedback();
              }}
            />
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-new`}>Mật khẩu mới</label>
          <input
            id={`${id}-new`}
            type={inputType}
            autoComplete="new-password"
            aria-describedby={`${id}-hint`}
            required
            value={newPassword}
            onChange={(event) => {
              setNewPassword(event.target.value);
              clearFeedback();
            }}
          />
          <small id={`${id}-hint`}>Từ 8 đến 128 ký tự.</small>
        </div>
        <div className="field">
          <label htmlFor={`${id}-confirmation`}>Nhập lại mật khẩu mới</label>
          <input
            id={`${id}-confirmation`}
            type={inputType}
            autoComplete="new-password"
            required
            value={confirmation}
            onChange={(event) => {
              setConfirmation(event.target.value);
              clearFeedback();
            }}
          />
        </div>
        {changing && (
          <label className="profile-password-visibility">
            <input
              type="checkbox"
              checked={showPasswords}
              onChange={(event) => {
                setShowPasswords(event.target.checked);
              }}
            />
            Hiện mật khẩu
          </label>
        )}
      </fieldset>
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
