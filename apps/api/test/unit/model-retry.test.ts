// docs/contract/plans.md, section 3: the server calls the model again after HTTP 429 and 5xx,
// with waits of 10, 15, 20 and 20 seconds, inside the 90-second limit of the agent.
import { describe, expect, it } from 'vitest';
import {
  ModelClientError,
  type ModelClient,
  type ModelGenerateRequest,
  type ModelGenerateResponse,
} from '../../src/plans/model-client.js';
import { RetryingModelClient } from '../../src/plans/model-retry.js';

const ANSWER: ModelGenerateResponse = {
  content: 'ok',
  toolCalls: [],
  finishReason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  model: 'fake-model',
};

function httpError(status: number): ModelClientError {
  return new ModelClientError('http_error', `OpenCode API returned HTTP ${status}.`, status);
}

// A model that answers from a script, and a clock that only the waits move.
function setup(outcomes: (ModelGenerateResponse | ModelClientError)[]) {
  let nowMs = 0;
  const waits: number[] = [];
  const requests: ModelGenerateRequest[] = [];
  const inner: ModelClient = {
    model: 'fake-model',
    generate(request) {
      requests.push(request);
      const next = outcomes.shift();
      if (next === undefined) return Promise.reject(new Error('the script has no more outcomes'));
      return next instanceof ModelClientError ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  const client = new RetryingModelClient(inner, {
    now: () => nowMs,
    sleep: (ms) => {
      waits.push(ms);
      nowMs += ms;
      return Promise.resolve();
    },
  });
  return { client, waits, requests };
}

const MESSAGES = [{ role: 'user' as const, content: 'hi' }];

describe('RetryingModelClient', () => {
  it('keeps the model name of the client that it wraps', () => {
    expect(setup([]).client.model).toBe('fake-model');
  });

  it('calls again after HTTP 429 and gives the rest of the time limit to the second call', async () => {
    const { client, waits, requests } = setup([httpError(429), ANSWER]);

    await expect(client.generate({ messages: MESSAGES, timeoutMs: 90_000 })).resolves.toEqual(
      ANSWER,
    );
    expect(waits).toEqual([10_000]);
    expect(requests.map((r) => r.timeoutMs)).toEqual([90_000, 80_000]);
  });

  it('calls again after HTTP 500, 502, 503 and 504, with waits of 10, 15, 20 and 20 seconds', async () => {
    const { client, waits } = setup([
      httpError(500),
      httpError(502),
      httpError(503),
      httpError(504),
      ANSWER,
    ]);

    await expect(client.generate({ messages: MESSAGES, timeoutMs: 90_000 })).resolves.toEqual(
      ANSWER,
    );
    expect(waits).toEqual([10_000, 15_000, 20_000, 20_000]);
  });

  it('stops after 4 waits and throws the last error', async () => {
    const last = httpError(429);
    const { client, waits, requests } = setup([
      httpError(429),
      httpError(429),
      httpError(429),
      httpError(429),
      last,
    ]);

    await expect(client.generate({ messages: MESSAGES })).rejects.toBe(last);
    expect(waits).toHaveLength(4);
    expect(requests).toHaveLength(5);
  });

  it('does not wait when less than 5 seconds of the time limit would remain after the wait', async () => {
    const refusal = httpError(429);
    const { client, waits } = setup([refusal]);

    await expect(client.generate({ messages: MESSAGES, timeoutMs: 14_999 })).rejects.toBe(refusal);
    expect(waits).toEqual([]);
  });

  it('waits when exactly 5 seconds of the time limit remain after the wait', async () => {
    const { client, waits } = setup([httpError(429), ANSWER]);

    await expect(client.generate({ messages: MESSAGES, timeoutMs: 15_000 })).resolves.toEqual(
      ANSWER,
    );
    expect(waits).toEqual([10_000]);
  });

  it('does not call again after a key error, a bad answer or a timeout', async () => {
    for (const failure of [
      httpError(401),
      httpError(404),
      new ModelClientError('invalid_response', 'OpenCode API returned an unexpected body.'),
      new ModelClientError('timeout', 'The model did not answer in time.'),
    ]) {
      const { client, waits } = setup([failure]);
      await expect(client.generate({ messages: MESSAGES, timeoutMs: 90_000 })).rejects.toBe(
        failure,
      );
      expect(waits).toEqual([]);
    }
  });

  it('does not call again after the caller aborted the request', async () => {
    const refusal = httpError(429);
    const { client, waits } = setup([refusal]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.generate({ messages: MESSAGES, timeoutMs: 90_000, signal: controller.signal }),
    ).rejects.toBe(refusal);
    expect(waits).toEqual([]);
  });
});
