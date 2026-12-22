import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Config } from '../config.js';

export type ModelRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: string;
  extraContent?: Record<string, unknown>;
}

export interface ModelMessage {
  role: ModelRole;
  content: string | null;
  toolCalls?: readonly ModelToolCall[];
  toolCallId?: string;
  name?: string;
}

export interface ModelToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ModelGenerateRequest {
  messages: readonly ModelMessage[];
  tools?: readonly ModelToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type ModelFinishReason = 'stop' | 'tool_calls' | 'length' | 'unknown';

export interface ModelGenerateResponse {
  content: string | null;
  toolCalls: readonly ModelToolCall[];
  finishReason: ModelFinishReason;
  usage: TokenUsage;
  model: string;
  /** The cost in US dollars that the provider reported for the call, when it reported one. */
  costUsd?: number;
}

export interface ModelClient {
  readonly model: string;
  generate(request: ModelGenerateRequest): Promise<ModelGenerateResponse>;
}

export type ModelClientErrorCode =
  'missing_key' | 'timeout' | 'aborted' | 'http_error' | 'process_error' | 'invalid_response';

export class ModelClientError extends Error {
  constructor(
    public readonly code: ModelClientErrorCode,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ModelClientError';
  }
}

export interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

/**
 * Reference pricing (USD per 1M tokens) for OpenCode Zen models.
 * Free models on OpenCode Zen / headless CLI cost $0.00.
 */
export const MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  'big-pickle': { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  'opencode/big-pickle': { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  'deepseek-v4.1-flash-free': { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  'mimo-v2.6-flash-free': { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  'claude-haiku-5-5': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 },
  'gpt-6-luna': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 },
  'deepseek-v4.1-flash': { inputPerMillionUsd: 0.12, outputPerMillionUsd: 0.48 },
  'deepseek/deepseek-v4.1-flash-1017': { inputPerMillionUsd: 0.08, outputPerMillionUsd: 0.1 },
  'gpt-4o-mini': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  'claude-haiku-4-5': { inputPerMillionUsd: 1.0, outputPerMillionUsd: 5.0 },
};

export const EMPTY_USAGE: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
};

export function addTokenUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export function calculateCostUsd(usage: TokenUsage, pricing: ModelPricing): number {
  return (
    (usage.inputTokens * pricing.inputPerMillionUsd +
      usage.outputTokens * pricing.outputPerMillionUsd) /
    1_000_000
  );
}

export function pricingForModel(model: string): ModelPricing | undefined {
  return MODEL_PRICING[model];
}

const DEFAULT_TIMEOUT_MS = 30_000;

interface CombinedSignal {
  signal: AbortSignal;
  reason: () => 'timeout' | 'aborted';
  cleanup: () => void;
}

function combineSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): CombinedSignal {
  const controller = new AbortController();
  let abortReason: 'timeout' | 'aborted' = 'aborted';

  const onExternalAbort = (): void => {
    abortReason = 'aborted';
    controller.abort();
  };

  if (externalSignal !== undefined) {
    if (externalSignal.aborted) {
      abortReason = 'aborted';
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      abortReason = 'timeout';
      controller.abort();
    }
  }, timeoutMs);

  return {
    signal: controller.signal,
    reason: () => abortReason,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface OpenCodeModelClientOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: ReasoningEffort;
  defaultTimeoutMs?: number;
  fetchImpl?: FetchLike;
}

const openAiResponseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                type: z.literal('function').optional(),
                extra_content: z.record(z.string(), z.unknown()).optional(),
                function: z.object({
                  name: z.string(),
                  arguments: z.string(),
                }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().default(0),
      completion_tokens: z.number().int().nonnegative().default(0),
      total_tokens: z.number().int().nonnegative().optional(),
      // OpenRouter reports the cost of the call in US dollars.
      cost: z.number().nonnegative().optional(),
    })
    .optional(),
});

function normalizeFinishReason(raw: string | null | undefined): ModelFinishReason {
  if (raw === 'stop' || raw === 'tool_calls' || raw === 'length') return raw;
  return 'unknown';
}

function serializeMessage(msg: ModelMessage): Record<string, unknown> {
  const base: Record<string, unknown> = {
    role: msg.role,
    content: msg.content,
  };
  if (msg.name !== undefined) base.name = msg.name;
  if (msg.toolCallId !== undefined) base.tool_call_id = msg.toolCallId;
  if (msg.toolCalls !== undefined && msg.toolCalls.length > 0) {
    base.tool_calls = msg.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: call.arguments },
      ...(call.extraContent !== undefined ? { extra_content: call.extraContent } : {}),
    }));
  }
  return base;
}

/** Calls the OpenCode Zen OpenAI-compatible HTTP API with timeout and AbortSignal support. */
export class OpenCodeModelClient implements ModelClient {
  readonly model: string;
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly provider: string | undefined;
  private readonly reasoningEffort: ReasoningEffort | undefined;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: OpenCodeModelClientOptions) {
    const trimmedKey = options.apiKey.trim();
    if (trimmedKey === '') {
      throw new ModelClientError('missing_key', 'OPENROUTER_API_KEY is required.');
    }
    this.apiKey = trimmedKey;
    const base = (options.baseUrl ?? 'https://opencode.ai/zen/v1').replace(/\/+$/, '');
    this.endpoint = `${base}/chat/completions`;
    // OpenCode Zen HTTP API expects bare model ids (e.g. `big-pickle`), whereas the CLI uses `opencode/big-pickle`.
    this.model = (options.model ?? 'big-pickle').replace(/^opencode\//, '');
    this.provider = options.provider;
    this.reasoningEffort = options.reasoningEffort;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  }

  async generate(request: ModelGenerateRequest): Promise<ModelGenerateResponse> {
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    const combined = combineSignals(request.signal, timeoutMs);

    const payload: Record<string, unknown> = {
      model: this.model,
      messages: request.messages.map(serializeMessage),
    };
    if (request.tools !== undefined && request.tools.length > 0) {
      payload.tools = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
    }
    if (request.temperature !== undefined) payload.temperature = request.temperature;
    if (request.maxTokens !== undefined) payload.max_tokens = request.maxTokens;
    if (this.provider !== undefined) {
      payload.provider = { order: [this.provider], allow_fallbacks: false };
    }
    if (this.reasoningEffort !== undefined) {
      payload.reasoning = { effort: this.reasoningEffort };
    }

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: combined.signal,
      });

      if (!response.ok) {
        const reason = providerErrorText(await response.json().catch(() => null));
        throw new ModelClientError(
          'http_error',
          reason === null
            ? `OpenCode API returned HTTP ${response.status}.`
            : `OpenCode API returned HTTP ${response.status}: ${reason}`,
          response.status,
        );
      }

      const raw = await response.json();
      const parsed = openAiResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ModelClientError('invalid_response', 'OpenCode API returned an unexpected body.');
      }

      const choice = parsed.data.choices[0];
      if (choice === undefined) {
        throw new ModelClientError('invalid_response', 'OpenCode API returned no choices.');
      }

      const inputTokens = parsed.data.usage?.prompt_tokens ?? 0;
      const outputTokens = parsed.data.usage?.completion_tokens ?? 0;
      const totalTokens = parsed.data.usage?.total_tokens ?? inputTokens + outputTokens;

      return {
        content: choice.message.content ?? null,
        toolCalls: (choice.message.tool_calls ?? []).map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
          ...(call.extra_content !== undefined ? { extraContent: call.extra_content } : {}),
        })),
        finishReason: normalizeFinishReason(choice.finish_reason),
        usage: { inputTokens, outputTokens, totalTokens },
        model: parsed.data.model ?? this.model,
        ...(parsed.data.usage?.cost === undefined ? {} : { costUsd: parsed.data.usage.cost }),
      };
    } catch (error) {
      if (error instanceof ModelClientError) throw error;
      if (combined.signal.aborted) {
        const reason = combined.reason();
        throw new ModelClientError(
          reason,
          reason === 'timeout'
            ? `Model call timed out after ${timeoutMs}ms.`
            : 'Model call aborted.',
        );
      }
      throw new ModelClientError(
        'http_error',
        error instanceof Error ? error.message : 'OpenCode API request failed.',
      );
    } finally {
      combined.cleanup();
    }
  }
}

export interface HeadlessCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export type HeadlessCommandRunner = (options: {
  command: string;
  args: readonly string[];
  stdin: string;
  signal: AbortSignal;
}) => Promise<HeadlessCommandResult>;

export interface OpenCodeHeadlessModelClientOptions {
  model?: string;
  defaultTimeoutMs?: number;
  runner?: HeadlessCommandRunner;
}

function defaultHeadlessRunner(options: {
  command: string;
  args: readonly string[];
  stdin: string;
  signal: AbortSignal;
}): Promise<HeadlessCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: options.signal,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({ exitCode, stdout, stderr });
    });

    child.stdin.write(options.stdin);
    child.stdin.end();
  });
}

const headlessEventSchema = z.object({
  type: z.string(),
  part: z
    .object({
      text: z.string().optional(),
      tokens: z
        .object({
          input: z.number().int().nonnegative().default(0),
          output: z.number().int().nonnegative().default(0),
        })
        .optional(),
    })
    .optional(),
});

function formatMessagesForHeadless(request: ModelGenerateRequest): string {
  const sections = request.messages.map((msg) => {
    const header =
      msg.role === 'tool' && msg.toolCallId !== undefined
        ? `[tool:${msg.toolCallId}${msg.name === undefined ? '' : `:${msg.name}`}]`
        : `[${msg.role}]`;
    const parts: string[] = [];
    if (msg.content !== null && msg.content !== '') {
      parts.push(msg.content);
    }
    if (msg.toolCalls !== undefined && msg.toolCalls.length > 0) {
      parts.push(
        `toolCalls: ${JSON.stringify(
          msg.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments })),
        )}`,
      );
    }
    return `${header}\n${parts.join('\n')}`;
  });
  if (request.tools !== undefined && request.tools.length > 0) {
    sections.push(
      `[tools]\n${JSON.stringify(
        request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      )}\nTo call tools, reply with JSON ONLY: {"toolCalls":[{"name":"<tool_name>","arguments":{...}}]}. Otherwise reply with your final JSON answer.`,
    );
  }
  return sections.join('\n\n');
}

const headlessToolCallItemSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).default({}),
});

const headlessToolCallsEnvelopeSchema = z.object({
  toolCalls: z.array(headlessToolCallItemSchema).min(1),
});

const headlessSingleToolCallSchema = z.object({
  tool: z.string().min(1),
  arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).default({}),
});

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

function normalizeToolCallArgs(args: string | Record<string, unknown>): string {
  return typeof args === 'string' ? args : JSON.stringify(args);
}

function parseHeadlessToolCalls(content: string | null): ModelToolCall[] {
  if (content === null) return [];
  const candidate = stripJsonCodeFence(content);
  if (!candidate.startsWith('{')) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return [];
  }
  const multi = headlessToolCallsEnvelopeSchema.safeParse(parsed);
  if (multi.success) {
    return multi.data.toolCalls.map((tc, index) => ({
      id: tc.id ?? `headless-tc-${index + 1}`,
      name: tc.name,
      arguments: normalizeToolCallArgs(tc.arguments),
    }));
  }
  const single = headlessSingleToolCallSchema.safeParse(parsed);
  if (single.success) {
    return [
      {
        id: 'headless-tc-1',
        name: single.data.tool,
        arguments: normalizeToolCallArgs(single.data.arguments),
      },
    ];
  }
  return [];
}

/**
 * Calls `opencode run --format json --model <model>` in headless mode.
 */
export class OpenCodeHeadlessModelClient implements ModelClient {
  readonly model: string;
  private readonly defaultTimeoutMs: number;
  private readonly runner: HeadlessCommandRunner;

  constructor(options: OpenCodeHeadlessModelClientOptions = {}) {
    const raw = options.model ?? 'opencode/big-pickle';
    this.model = raw.includes('/') ? raw : `opencode/${raw}`;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.runner = options.runner ?? defaultHeadlessRunner;
  }

  async generate(request: ModelGenerateRequest): Promise<ModelGenerateResponse> {
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    const combined = combineSignals(request.signal, timeoutMs);

    try {
      const result = await this.runner({
        command: 'opencode',
        args: ['run', '--format', 'json', '--model', this.model],
        stdin: formatMessagesForHeadless(request),
        signal: combined.signal,
      });

      if (result.exitCode !== 0) {
        throw new ModelClientError(
          'process_error',
          `opencode headless exited with code ${result.exitCode ?? 'null'}.`,
        );
      }

      const texts: string[] = [];
      let inputTokens = 0;
      let outputTokens = 0;

      for (const line of result.stdout.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        let jsonLine: unknown;
        try {
          jsonLine = JSON.parse(trimmed);
        } catch {
          continue;
        }
        const parsed = headlessEventSchema.safeParse(jsonLine);
        if (!parsed.success) continue;
        if (parsed.data.type === 'text' && parsed.data.part?.text !== undefined) {
          texts.push(parsed.data.part.text);
        }
        if (parsed.data.part?.tokens !== undefined) {
          inputTokens += parsed.data.part.tokens.input;
          outputTokens += parsed.data.part.tokens.output;
        }
      }

      const content = texts.length > 0 ? texts.join('') : result.stdout.trim() || null;
      const toolCalls =
        request.tools !== undefined && request.tools.length > 0
          ? parseHeadlessToolCalls(content)
          : [];
      return {
        content: toolCalls.length > 0 ? null : content,
        toolCalls,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
        },
        model: this.model,
      };
    } catch (error) {
      if (error instanceof ModelClientError) throw error;
      if (combined.signal.aborted) {
        const reason = combined.reason();
        throw new ModelClientError(
          reason,
          reason === 'timeout'
            ? `Model call timed out after ${timeoutMs}ms.`
            : 'Model call aborted.',
        );
      }
      throw new ModelClientError(
        'process_error',
        error instanceof Error ? error.message : 'opencode headless invocation failed.',
      );
    } finally {
      combined.cleanup();
    }
  }
}

export interface FakeModelResponseInput {
  content?: string | null;
  toolCalls?: readonly ModelToolCall[];
  finishReason?: ModelFinishReason;
  usage?: Partial<TokenUsage>;
  model?: string;
  delayMs?: number;
  /** The cost that the provider reports for the call, as OpenRouter does. */
  costUsd?: number;
}

export type FakeModelStep =
  | FakeModelResponseInput
  | ((request: ModelGenerateRequest) => FakeModelResponseInput | Promise<FakeModelResponseInput>);

/** Deterministic scripted ModelClient for unit and contract tests (zero network). */
export class FakeModelClient implements ModelClient {
  readonly model: string;
  readonly calls: ModelGenerateRequest[] = [];
  totalUsage: TokenUsage = { ...EMPTY_USAGE };
  private readonly steps: FakeModelStep[];
  private cursor = 0;

  constructor(steps: readonly FakeModelStep[] = [], model = 'fake-model') {
    this.steps = [...steps];
    this.model = model;
  }

  async generate(request: ModelGenerateRequest): Promise<ModelGenerateResponse> {
    this.calls.push(request);
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const combined = combineSignals(request.signal, timeoutMs);

    try {
      if (combined.signal.aborted) {
        const reason = combined.reason();
        throw new ModelClientError(
          reason,
          reason === 'timeout'
            ? `Model call timed out after ${timeoutMs}ms.`
            : 'Model call aborted.',
        );
      }

      const step = this.steps[this.cursor];
      if (step === undefined) {
        throw new ModelClientError(
          'invalid_response',
          'FakeModelClient has no scripted step left.',
        );
      }
      this.cursor += 1;

      const resolved = typeof step === 'function' ? await step(request) : step;
      if (resolved.delayMs !== undefined && resolved.delayMs > 0) {
        await waitWithSignal(resolved.delayMs, combined.signal, () => combined.reason(), timeoutMs);
      }

      const inputTokens = resolved.usage?.inputTokens ?? 100;
      const outputTokens = resolved.usage?.outputTokens ?? 50;
      const totalTokens = resolved.usage?.totalTokens ?? inputTokens + outputTokens;
      const usage: TokenUsage = { inputTokens, outputTokens, totalTokens };
      this.totalUsage = addTokenUsage(this.totalUsage, usage);

      const toolCalls = resolved.toolCalls ?? [];
      return {
        content: resolved.content ?? null,
        toolCalls,
        finishReason: resolved.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
        usage,
        model: resolved.model ?? this.model,
        ...(resolved.costUsd === undefined ? {} : { costUsd: resolved.costUsd }),
      };
    } finally {
      combined.cleanup();
    }
  }
}

function waitWithSignal(
  ms: number,
  signal: AbortSignal,
  reason: () => 'timeout' | 'aborted',
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      const r = reason();
      reject(
        new ModelClientError(
          r,
          r === 'timeout' ? `Model call timed out after ${timeoutMs}ms.` : 'Model call aborted.',
        ),
      );
      return;
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = (): void => {
      clearTimeout(timer);
      const r = reason();
      reject(
        new ModelClientError(
          r,
          r === 'timeout' ? `Model call timed out after ${timeoutMs}ms.` : 'Model call aborted.',
        ),
      );
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const MAX_PROVIDER_TEXT = 200;

/**
 * The kind and text of a provider's error body, for the log line of a failed call. OpenCode sends
 * `{ error: { type, message } }`. The OpenAI-compatible API of Gemini sends
 * `[{ error: { status, message } }]`. A body of another shape gives `null`. The text never reaches
 * a client of the API: the answer names only the HTTP status (docs/contract/plans.md, section 3).
 */
function providerErrorText(body: unknown): string | null {
  const first: unknown = Array.isArray(body) ? body[0] : body;
  if (typeof first !== 'object' || first === null || !('error' in first)) return null;
  const error = first.error;
  if (typeof error === 'string') return error.slice(0, MAX_PROVIDER_TEXT);
  if (typeof error !== 'object' || error === null) return null;
  const field = (name: string): string | null => {
    const value: unknown = (error as Record<string, unknown>)[name];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  const kind = field('type') ?? field('status');
  const message = field('message');
  const text = [kind, message].filter((part) => part !== null).join(': ');
  return text.length === 0 ? null : text.slice(0, MAX_PROVIDER_TEXT);
}

export function createModelClient(
  config: Pick<
    Config,
    'OPENROUTER_API_KEY' | 'OPENROUTER_BASE_URL' | 'OPENROUTER_MODEL' | 'OPENROUTER_MODE'
  > &
    Partial<Pick<Config, 'OPENROUTER_PROVIDER' | 'OPENROUTER_REASONING_EFFORT'>>,
): ModelClient | null {
  if (config.OPENROUTER_MODE === 'headless') {
    return new OpenCodeHeadlessModelClient({ model: config.OPENROUTER_MODEL });
  }
  if (config.OPENROUTER_API_KEY === undefined) {
    return null;
  }
  return new OpenCodeModelClient({
    apiKey: config.OPENROUTER_API_KEY,
    baseUrl: config.OPENROUTER_BASE_URL,
    model: config.OPENROUTER_MODEL,
    ...(config.OPENROUTER_PROVIDER !== undefined ? { provider: config.OPENROUTER_PROVIDER } : {}),
    ...(config.OPENROUTER_REASONING_EFFORT !== undefined
      ? { reasoningEffort: config.OPENROUTER_REASONING_EFFORT }
      : {}),
  });
}
