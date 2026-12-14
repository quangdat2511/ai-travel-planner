import { describe, expect, it } from 'vitest';
import {
  addTokenUsage,
  calculateCostUsd,
  createModelClient,
  FakeModelClient,
  ModelClientError,
  OpenCodeHeadlessModelClient,
  OpenCodeModelClient,
  pricingForModel,
  type FetchLike,
  type HeadlessCommandRunner,
} from '../../src/plans/model-client.js';

describe('FakeModelClient', () => {
  it('returns scripted text and tool calls and tracks token usage', async () => {
    const client = new FakeModelClient([
      {
        toolCalls: [{ id: 'tc-1', name: 'search_places', arguments: '{"q":"cafe"}' }],
        usage: { inputTokens: 120, outputTokens: 30 },
      },
      {
        content: 'Here are the recommended places.',
        usage: { inputTokens: 200, outputTokens: 80 },
      },
    ]);

    const first = await client.generate({
      messages: [{ role: 'user', content: 'Plan a cafe trip' }],
      tools: [{ name: 'search_places', description: 'Search places', parameters: {} }],
    });
    expect(first.finishReason).toBe('tool_calls');
    expect(first.toolCalls).toHaveLength(1);
    expect(first.toolCalls[0]?.name).toBe('search_places');
    expect(first.usage).toEqual({ inputTokens: 120, outputTokens: 30, totalTokens: 150 });

    const second = await client.generate({
      messages: [
        { role: 'user', content: 'Plan a cafe trip' },
        { role: 'assistant', content: null, toolCalls: first.toolCalls },
        { role: 'tool', toolCallId: 'tc-1', content: '[]' },
      ],
    });
    expect(second.finishReason).toBe('stop');
    expect(second.content).toBe('Here are the recommended places.');
    expect(client.calls).toHaveLength(2);
    expect(client.totalUsage).toEqual({ inputTokens: 320, outputTokens: 110, totalTokens: 430 });
  });

  it('aborts when caller AbortSignal fires', async () => {
    const client = new FakeModelClient([{ content: 'late', delayMs: 200 }]);
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 10);

    await expect(
      client.generate({
        messages: [{ role: 'user', content: 'hi' }],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'ModelClientError', code: 'aborted' });
  });

  it('times out when timeoutMs is exceeded', async () => {
    const client = new FakeModelClient([{ content: 'slow', delayMs: 200 }]);

    await expect(
      client.generate({
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 15,
      }),
    ).rejects.toMatchObject({ name: 'ModelClientError', code: 'timeout' });
  });
});

describe('OpenCodeModelClient', () => {
  it('requires a non-empty API key', () => {
    expect(() => new OpenCodeModelClient({ apiKey: '   ' })).toThrow(ModelClientError);
  });

  it('sends OpenAI-compatible request and parses tool calls and token usage', async () => {
    const seen: { url: string; auth: string | undefined; body: unknown }[] = [];
    const fakeFetch: FetchLike = (url, init) => {
      seen.push({
        url,
        auth: init.headers.authorization,
        body: JSON.parse(init.body) as unknown,
      });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            model: 'gpt-4o-mini',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'get_weather', arguments: '{"date":"2026-12-12"}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 450, completion_tokens: 25, total_tokens: 475 },
          }),
      });
    };

    const client = new OpenCodeModelClient({
      apiKey: 'secret-opencode-key',
      baseUrl: 'https://opencode.ai/zen/v1/',
      model: 'gpt-4o-mini',
      fetchImpl: fakeFetch,
    });

    const response = await client.generate({
      messages: [{ role: 'user', content: 'Check weather' }],
      tools: [
        {
          name: 'get_weather',
          description: 'Get HCMC weather forecast',
          parameters: { type: 'object' },
        },
      ],
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('https://opencode.ai/zen/v1/chat/completions');
    expect(seen[0]?.auth).toBe('Bearer secret-opencode-key');
    expect(response).toEqual({
      content: null,
      toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: '{"date":"2026-12-12"}' }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 450, outputTokens: 25, totalTokens: 475 },
      model: 'gpt-4o-mini',
    });
  });

  it('never leaks the API key on HTTP failure', async () => {
    const fakeFetch: FetchLike = () =>
      Promise.resolve({
        ok: false,
        status: 429,
        json: () => Promise.resolve({ error: 'rate limit' }),
      });

    const client = new OpenCodeModelClient({
      apiKey: 'super-secret-key-value',
      fetchImpl: fakeFetch,
    });

    const err = await client
      .generate({ messages: [{ role: 'user', content: 'hi' }] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelClientError);
    expect((err as ModelClientError).code).toBe('http_error');
    expect((err as ModelClientError).status).toBe(429);
    expect((err as ModelClientError).message).not.toContain('super-secret-key-value');
  });

  it('adds the error type and text of an OpenCode body to the error, for the log', async () => {
    const fakeFetch: FetchLike = () =>
      Promise.resolve({
        ok: false,
        status: 429,
        json: () =>
          Promise.resolve({
            type: 'error',
            error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached.' },
          }),
      });
    const client = new OpenCodeModelClient({
      apiKey: 'super-secret-key-value',
      fetchImpl: fakeFetch,
    });

    const err = await client
      .generate({ messages: [{ role: 'user', content: 'hi' }] })
      .catch((e: unknown) => e);
    expect((err as ModelClientError).message).toBe(
      'OpenCode API returned HTTP 429: FreeUsageLimitError: Free usage limit reached.',
    );
  });

  it('adds the status and text of a Gemini array body to the error, for the log', async () => {
    const fakeFetch: FetchLike = () =>
      Promise.resolve({
        ok: false,
        status: 429,
        json: () =>
          Promise.resolve([
            {
              error: {
                code: 429,
                message: 'Resource has been exhausted.',
                status: 'RESOURCE_EXHAUSTED',
              },
            },
          ]),
      });
    const client = new OpenCodeModelClient({
      apiKey: 'super-secret-key-value',
      fetchImpl: fakeFetch,
    });

    const err = await client
      .generate({ messages: [{ role: 'user', content: 'hi' }] })
      .catch((e: unknown) => e);
    expect((err as ModelClientError).status).toBe(429);
    expect((err as ModelClientError).message).toBe(
      'OpenCode API returned HTTP 429: RESOURCE_EXHAUSTED: Resource has been exhausted.',
    );
  });

  it('keeps the short message when the error body cannot be read', async () => {
    const fakeFetch: FetchLike = () =>
      Promise.resolve({
        ok: false,
        status: 502,
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
      });
    const client = new OpenCodeModelClient({
      apiKey: 'super-secret-key-value',
      fetchImpl: fakeFetch,
    });

    const err = await client
      .generate({ messages: [{ role: 'user', content: 'hi' }] })
      .catch((e: unknown) => e);
    expect((err as ModelClientError).message).toBe('OpenCode API returned HTTP 502.');
  });

  it('cancels an in-flight request when AbortSignal aborts', async () => {
    const fakeFetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(new Error('Aborted'));
        });
      });

    const client = new OpenCodeModelClient({
      apiKey: 'secret-key',
      fetchImpl: fakeFetch,
    });
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 10);

    await expect(
      client.generate({
        messages: [{ role: 'user', content: 'hi' }],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'ModelClientError', code: 'aborted' });
  });
});

describe('OpenCodeHeadlessModelClient', () => {
  it('parses NDJSON text and token usage from opencode run', async () => {
    const runner: HeadlessCommandRunner = (opts) => {
      expect(opts.command).toBe('opencode');
      expect(opts.args).toEqual(['run', '--format', 'json', '--model', 'opencode/big-pickle']);
      const stdout = [
        JSON.stringify({ type: 'text', part: { text: '{"dayFrame":"Morning"}' } }),
        JSON.stringify({
          type: 'step_finish',
          part: { tokens: { input: 300, output: 45 } },
        }),
      ].join('\n');
      return Promise.resolve({ exitCode: 0, stdout, stderr: '' });
    };

    const client = new OpenCodeHeadlessModelClient({
      model: 'opencode/big-pickle',
      runner,
    });
    const res = await client.generate({
      messages: [{ role: 'user', content: 'Propose day frame' }],
    });

    expect(res.content).toBe('{"dayFrame":"Morning"}');
    expect(res.usage).toEqual({ inputTokens: 300, outputTokens: 45, totalTokens: 345 });
  });

  it('throws process_error when opencode exits non-zero', async () => {
    const runner: HeadlessCommandRunner = () =>
      Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not logged in' });
    const client = new OpenCodeHeadlessModelClient({ runner });

    await expect(
      client.generate({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ name: 'ModelClientError', code: 'process_error' });
  });

  it('parses text-based tool calls in headless mode when tools are provided', async () => {
    const runner: HeadlessCommandRunner = (opts) => {
      expect(opts.stdin).toContain('search_places');
      const stdout = JSON.stringify({
        type: 'text',
        part: {
          text: '```json\n{"toolCalls":[{"name":"search_places","arguments":{"limit":5}}]}\n```',
        },
      });
      return Promise.resolve({ exitCode: 0, stdout, stderr: '' });
    };

    const client = new OpenCodeHeadlessModelClient({ runner });
    const res = await client.generate({
      messages: [{ role: 'user', content: 'Find places' }],
      tools: [
        { name: 'search_places', description: 'Search places', parameters: { type: 'object' } },
      ],
    });

    expect(res.finishReason).toBe('tool_calls');
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]?.name).toBe('search_places');
    expect(JSON.parse(res.toolCalls[0]?.arguments ?? '{}')).toEqual({ limit: 5 });
  });
});

describe('createModelClient and pricing', () => {
  it('selects client by mode and key presence', () => {
    expect(
      createModelClient({
        OPENROUTER_API_KEY: undefined,
        OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
        OPENROUTER_MODEL: 'deepseek/deepseek-v4.1-flash-1017',
        OPENROUTER_MODE: 'api',
      }),
    ).toBeNull();

    const apiClient = createModelClient({
      OPENROUTER_API_KEY: 'test-key',
      OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
      OPENROUTER_MODEL: 'gpt-4o-mini',
      OPENROUTER_MODE: 'api',
    });
    expect(apiClient).toBeInstanceOf(OpenCodeModelClient);

    const headlessClient = createModelClient({
      OPENROUTER_API_KEY: undefined,
      OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
      OPENROUTER_MODEL: 'opencode/big-pickle',
      OPENROUTER_MODE: 'headless',
    });
    expect(headlessClient).toBeInstanceOf(OpenCodeHeadlessModelClient);
  });

  it('computes token totals and USD cost accurately', () => {
    const total = addTokenUsage(
      { inputTokens: 10_000, outputTokens: 1_500, totalTokens: 11_500 },
      { inputTokens: 5_000, outputTokens: 500, totalTokens: 5_500 },
    );
    expect(total).toEqual({ inputTokens: 15_000, outputTokens: 2_000, totalTokens: 17_000 });

    const freePricing = pricingForModel('opencode/big-pickle');
    expect(freePricing).toEqual({ inputPerMillionUsd: 0, outputPerMillionUsd: 0 });
    expect(
      calculateCostUsd(total, freePricing ?? { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }),
    ).toBe(0);

    const paidPricing = pricingForModel('gpt-4o-mini');
    expect(paidPricing).toEqual({ inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 });
    // 15,000 * 0.15 / 1e6 + 2,000 * 0.60 / 1e6 = 0.00225 + 0.0012 = 0.00345
    const cost = calculateCostUsd(
      total,
      paidPricing ?? { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
    );
    expect(cost).toBeCloseTo(0.00345, 8);

    const openRouterPricing = pricingForModel('deepseek/deepseek-v4.1-flash-1017');
    expect(openRouterPricing).toEqual({ inputPerMillionUsd: 0.08, outputPerMillionUsd: 0.1 });
  });

  it('sends OpenRouter provider routing and reasoning effort when configured', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    let capturedUrl: string | undefined;
    const fetchImpl: FetchLike = (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body) as Record<string, unknown>;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            model: 'deepseek/deepseek-v4.1-flash-1017',
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
      });
    };

    const client = new OpenCodeModelClient({
      apiKey: 'test-key',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'deepseek/deepseek-v4.1-flash-1017',
      provider: 'relace/fp4',
      reasoningEffort: 'low',
      fetchImpl,
    });

    await client.generate({ messages: [{ role: 'user', content: 'hi' }] });

    expect(capturedUrl).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(capturedBody?.provider).toEqual({ order: ['relace/fp4'], allow_fallbacks: false });
    expect(capturedBody?.reasoning).toEqual({ effort: 'low' });
  });
});
