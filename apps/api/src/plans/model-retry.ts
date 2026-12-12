import {
  ModelClientError,
  type ModelClient,
  type ModelGenerateRequest,
  type ModelGenerateResponse,
} from './model-client.js';

// docs/contract/plans.md, section 3. A free tier of a model provider allows only a few calls each
// minute, and one plan needs several calls in a row. So a call that answers HTTP 429 or 5xx is
// sent again after a wait, inside the 90-second limit of the agent. The agent passes the time that
// is left as `timeoutMs`, so a wait never makes a plan longer than 90 seconds.

export const RETRY_WAITS_MS: readonly number[] = [10_000, 15_000, 20_000, 20_000];

/** After a wait, this much of the time limit must remain for one more call. */
export const MIN_MS_AFTER_WAIT = 5_000;

const RETRY_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);

export interface RetryOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class RetryingModelClient implements ModelClient {
  readonly model: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly inner: ModelClient,
    options: RetryOptions = {},
  ) {
    this.model = inner.model;
    this.now = options.now ?? (() => Date.now());
    this.sleep =
      options.sleep ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
  }

  async generate(request: ModelGenerateRequest): Promise<ModelGenerateResponse> {
    const startedMs = this.now();
    const timeLeft = (): number | undefined =>
      request.timeoutMs === undefined ? undefined : request.timeoutMs - (this.now() - startedMs);

    for (let attempt = 0; ; attempt += 1) {
      const timeoutMs = timeLeft();
      try {
        return await this.inner.generate(
          timeoutMs === undefined ? request : { ...request, timeoutMs },
        );
      } catch (error) {
        const waitMs = RETRY_WAITS_MS[attempt];
        const left = timeLeft();
        const retry =
          waitMs !== undefined &&
          isRetryable(error) &&
          request.signal?.aborted !== true &&
          (left === undefined || left >= waitMs + MIN_MS_AFTER_WAIT);
        if (!retry) throw error;
        await this.sleep(waitMs);
      }
    }
  }
}

function isRetryable(error: unknown): boolean {
  return (
    error instanceof ModelClientError &&
    error.code === 'http_error' &&
    error.status !== undefined &&
    RETRY_STATUSES.has(error.status)
  );
}
