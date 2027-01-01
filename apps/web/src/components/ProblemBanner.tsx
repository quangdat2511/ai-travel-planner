import { WarningCircleIcon } from '@phosphor-icons/react';
import { describeApiError } from '../api/problem.js';

export interface ProblemBannerProps {
  error: unknown;
  className?: string;
}

export function ProblemBanner({ error, className }: ProblemBannerProps) {
  if (error === null || error === undefined) return null;

  const described = describeApiError(error);
  const fieldEntries = Object.entries(described.fieldErrors);

  return (
    <div
      role="alert"
      className={className ? `problem-banner ${className}` : 'problem-banner'}
      data-problem-kind={described.kind}
    >
      <p className="problem-title">
        <WarningCircleIcon size={18} weight="fill" aria-hidden="true" />
        <span>{described.title}</span>
      </p>
      <p className="problem-detail">{described.detail}</p>
      {fieldEntries.length > 0 && (
        <ul className="problem-fields">
          {fieldEntries.map(([field, messages]) =>
            messages.map((message, index) => (
              <li key={`${field}-${String(index)}`}>
                <strong>{field}</strong>: {message}
              </li>
            )),
          )}
        </ul>
      )}
    </div>
  );
}
