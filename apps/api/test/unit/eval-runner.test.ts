import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../../src/data/dataset.js';
import { runEvalBatch, runEvalRequest } from '../../src/eval/runner.js';
import type { EvalRequest } from '../../src/eval/types.js';
import { validateEvalStops } from '../../src/eval/validator.js';
import { loadEvalWeather } from '../../src/eval/weather.js';
import { catalogOf } from '../../src/plans/catalog.js';
import { FakeModelClient, ModelClientError } from '../../src/plans/model-client.js';

const ROOT_DIR = fileURLToPath(new URL('../../../../', import.meta.url));
const EVAL_DATA_DIR = join(ROOT_DIR, 'travel-eval', 'data');
const EVAL_SCRIPT = join(ROOT_DIR, 'travel-eval', 'eval.mjs');

describe('eval runner and tools', () => {
  it('offers validated first-stop windows and affordable menu items in one search for all dates', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const request: EvalRequest = {
      id: 'r-search-options',
      asOf: '2026-12-14',
      dates: ['2026-12-15', '2026-12-16'],
      hours: { from: '09:00', to: '16:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 60_000 },
      interests: { me: ['nature', 'history'] },
    };
    const fake = new FakeModelClient([
      { toolCalls: [{ id: 'search', name: 'search_places', arguments: '{}' }] },
      ({ messages }) => {
        const result = JSON.parse(messages.at(-1)?.content ?? '{}') as {
          firstStopOptions: {
            date: string;
            options: { place: string; from: string; to: string; item: string; priceVnd: number }[];
          }[];
        };
        expect(result.firstStopOptions.map(({ date }) => date)).toEqual(request.dates);
        const stops = result.firstStopOptions.map(({ date, options }) => {
          expect(options.length).toBeGreaterThan(1);
          const choices = options.map(({ place, from, to, item, priceVnd }) => {
            const stop = { date, place, start: from, end: to, items: [{ item }] };
            expect(priceVnd).toBeLessThanOrEqual(30_000);
            expect(
              validateEvalStops([stop], { ...request, dates: [date] }, catalog, weather).valid,
            ).toBe(true);
            return stop;
          });
          return choices[0];
        });
        return { content: JSON.stringify({ stops }) };
      },
    ]);

    const result = await runEvalRequest(request, { dataset, catalog, weather, modelClient: fake });
    expect(result.valid).toBe(true);
    expect(result.plan.toolCalls).toBe(1);
    expect(fake.calls).toHaveLength(2);
  });

  it('runs a batch with FakeModelClient, logs verbatim tool calls, and passes eval.mjs', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const validStops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '11:00',
        items: [{ item: p001Item.itemId }],
      },
    ];

    const fake = new FakeModelClient(
      [
        {
          toolCalls: [
            { id: 'c1', name: 'get_profile', arguments: JSON.stringify({ member: 'me' }) },
            {
              id: 'c2',
              name: 'search_places',
              arguments: JSON.stringify({ type: 'museum', date: '2026-12-14' }),
            },
            { id: 'c3', name: 'get_menu', arguments: JSON.stringify({ place: 'p001' }) },
            {
              id: 'c4',
              name: 'get_travel_time',
              arguments: JSON.stringify({ from: 'p014', to: 'p001' }),
            },
            { id: 'c5', name: 'get_weather', arguments: JSON.stringify({ date: '2026-12-14' }) },
            { id: 'c6', name: 'compute_cost', arguments: JSON.stringify({ stops: validStops }) },
            { id: 'c7', name: 'validate_plan', arguments: JSON.stringify({ stops: validStops }) },
          ],
        },
        {
          // Even if the model tries to return a bogus perPersonCost, the runner must ignore it
          // and compute perPersonCost from the dataset menu.
          content: JSON.stringify({ stops: validStops, perPersonCost: { me: 1 } }),
        },
      ],
      'fake-eval-model',
    );

    const dir = mkdtempSync(join(tmpdir(), 'atp-eval-test-'));
    try {
      const reqPath = join(dir, 'requests.jsonl');
      const plansPath = join(dir, 'plans.jsonl');
      const toolsPath = join(dir, 'tool-log.jsonl');
      writeFileSync(
        reqPath,
        `${JSON.stringify({
          id: 'r01',
          asOf: '2026-12-14',
          dates: ['2026-12-14'],
          hours: { from: '08:00', to: '18:00' },
          startingPoint: 'p014',
          budget: { kind: 'individual', amount: 300000 },
          interests: { me: ['history', 'culture'] },
        })}\n`,
        'utf8',
      );

      let tick = Date.parse('2026-12-14T08:00:00Z');
      const summary = await runEvalBatch({
        dataDir: EVAL_DATA_DIR,
        requestsPath: reqPath,
        plansPath,
        toolsPath,
        modelClient: fake,
        now: () => {
          tick += 500;
          return new Date(tick);
        },
      });

      expect(summary.totalRequests).toBe(1);
      expect(summary.validPlans).toBe(1);
      expect(summary.totalToolCalls).toBe(7);

      const planLine = JSON.parse(readFileSync(plansPath, 'utf8').trim()) as {
        requestId: string;
        perPersonCost: Record<string, number>;
        toolCalls: number;
      };
      expect(planLine.requestId).toBe('r01');
      expect(planLine.perPersonCost).toEqual({ me: p001Item.priceVnd });
      expect(planLine.toolCalls).toBe(7);

      // Score with the teacher's unmodified eval.mjs -> must exit 0 and print PASS.
      const stdout = execFileSync(
        process.execPath,
        [
          EVAL_SCRIPT,
          '--data',
          EVAL_DATA_DIR,
          '--requests',
          reqPath,
          '--plans',
          plansPath,
          '--tools',
          toolsPath,
        ],
        { encoding: 'utf8' },
      );
      expect(stdout.trim().endsWith('PASS')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps member preferences in the request data and denies profile lookups', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const item = dataset.menuOf('p001')[0];
    if (item === undefined) throw new Error('Expected a menu item for p001.');
    const preferences = ['history', 'Quán cà phê giá rẻ hợp với budget sinh viên.'];
    const req: EvalRequest = {
      id: 'r-preferences',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: {
        kind: 'group',
        total: 300000,
        members: [{ id: 'm1', cap: 100000 }, { id: 'm2' }],
      },
      interests: { m1: preferences, m2: ['culture'], outsider: ['nature'] },
    };
    const profile = { id: 'profile', name: 'get_profile', arguments: '{"member":"m2"}' };
    const fake = new FakeModelClient([
      { toolCalls: [profile] },
      ({ messages }) => {
        expect(messages.at(-1)).toEqual({
          role: 'tool',
          name: 'get_profile',
          toolCallId: profile.id,
          content: JSON.stringify({ ok: false, error: 'Profile lookups are unavailable in eval.' }),
        });
        return {
          content: JSON.stringify({
            stops: [
              {
                date: '2026-12-14',
                place: 'p001',
                start: '09:00',
                end: '10:00',
                items: [{ item: item.itemId }],
              },
            ],
          }),
        };
      },
    ]);

    const result = await runEvalRequest(req, {
      modelClient: fake,
      dataset,
      catalog: catalogOf(dataset),
      weather: await loadEvalWeather(EVAL_DATA_DIR),
    });

    expect(fake.calls[0]?.tools?.map((tool) => tool.name)).not.toContain('get_profile');
    const requestData = JSON.parse(fake.calls[0]?.messages[1]?.content ?? '{}') as unknown;
    expect(requestData).toMatchObject({
      constraints: {
        budget: { kind: 'group', total: 300000 },
        effectivePerPersonCapVnd: 100000,
        memberIds: ['m1', 'm2'],
      },
      preferences: { m1: preferences, m2: ['culture'] },
    });
    expect(requestData).not.toHaveProperty('preferences.outsider');
    expect(requestData).not.toHaveProperty('constraints.budget.members');
    expect(result.valid).toBe(true);
    expect(result.toolLog).toEqual([
      { requestId: req.id, seq: 1, tool: 'get_profile', args: { member: 'm2' } },
    ]);
  });

  it('logs invalid JSON tool arguments verbatim as a string', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const req: EvalRequest = {
      id: 'r-bad-json',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const fake = new FakeModelClient([
      { toolCalls: [{ id: 'c1', name: 'get_menu', arguments: '{"place": "p001"' }] },
      {
        content: JSON.stringify({
          stops: [
            {
              date: '2026-12-14',
              place: 'p001',
              start: '09:00',
              end: '10:30',
              items: [{ item: p001Item.itemId }],
            },
          ],
        }),
      },
    ]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.toolLog).toHaveLength(1);
    expect(result.toolLog[0]?.args).toBe('{"place": "p001"');
    expect(result.plan.toolCalls).toBe(1);
  });

  it('enforces the 12 tool-call hard limit and matches plan.toolCalls to toolLog length', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const req: EvalRequest = {
      id: 'r-limit-tools',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const manyCalls = Array.from({ length: 15 }, (_, i) => ({
      id: `c${i + 1}`,
      name: 'get_profile',
      arguments: JSON.stringify({ member: 'me' }),
    }));
    const fake = new FakeModelClient([{ toolCalls: manyCalls }]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.limitReached).toBe('tool_calls');
    expect(result.toolLog).toHaveLength(12);
    expect(result.plan.toolCalls).toBe(12);
  });

  it('enforces the 2 repair-round hard limit', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const req: EvalRequest = {
      id: 'r-limit-repairs',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const badOutput = JSON.stringify({ stops: [] });
    const fake = new FakeModelClient([
      { content: badOutput },
      { content: badOutput },
      { content: badOutput },
    ]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.limitReached).toBe('repair_rounds');
    expect(result.repairRounds).toBe(2);
    expect(result.valid).toBe(false);
  });

  it('enforces the 90-second timeout limit', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const req: EvalRequest = {
      id: 'r-timeout',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    let currentMs = Date.parse('2026-12-14T08:00:00Z');
    const fake = new FakeModelClient([
      () => {
        currentMs += 95_000;
        return { content: JSON.stringify({ stops: [] }) };
      },
    ]);

    const result = await runEvalRequest(req, {
      modelClient: fake,
      dataset,
      catalog,
      weather,
      now: () => new Date(currentMs),
    });
    expect(result.limitReached).toBe('timeout');
  });

  it('recovers a valid schedule via final non-tool response when 12-call limit is reached', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const validStops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '11:00',
        items: [{ item: p001Item.itemId }],
      },
    ];
    const req: EvalRequest = {
      id: 'r-recover',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const manyCalls = Array.from({ length: 13 }, (_, i) => ({
      id: `c${i + 1}`,
      name: 'get_profile',
      arguments: JSON.stringify({ member: 'me' }),
    }));
    const fake = new FakeModelClient([
      { toolCalls: manyCalls },
      { content: JSON.stringify({ stops: validStops }) },
    ]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.limitReached).toBe('tool_calls');
    expect(result.plan.toolCalls).toBe(12);
    expect(result.valid).toBe(true);
    expect(result.plan.stops).toHaveLength(1);
  });

  it('discards a final non-tool response after the eval deadline', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const req: EvalRequest = {
      id: 'r-late-recovery',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };
    const menuItem = dataset.menuOf('p001')[0];
    if (menuItem === undefined) throw new Error('Expected a menu item for p001');
    const stops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '11:00',
        items: [{ item: menuItem.itemId }],
      },
    ];
    let currentMs = Date.parse('2026-12-14T08:00:00Z');
    const fake = new FakeModelClient([
      {
        toolCalls: Array.from({ length: 13 }, (_, index) => ({
          id: `c${index}`,
          name: 'get_menu',
          arguments: '{"placeId":"p001"}',
        })),
      },
      () => {
        currentMs += 91_000;
        return { content: JSON.stringify({ stops }) };
      },
    ]);

    const result = await runEvalRequest(req, {
      modelClient: fake,
      dataset,
      catalog,
      weather,
      now: () => new Date(currentMs),
    });
    expect(fake.calls).toHaveLength(2);
    expect(result.plan.toolCalls).toBe(12);
    expect(result.limitReached).toBe('timeout');
    expect(result.plan.stops).not.toEqual(stops);
  });

  it('runs non-tool repair rounds to fix violations after hitting 12-call limit', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const req: EvalRequest = {
      id: 'r-repair-after-12',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const manyCalls = Array.from({ length: 13 }, (_, i) => ({
      id: `c${i + 1}`,
      name: 'get_profile',
      arguments: JSON.stringify({ member: 'me' }),
    }));
    const badStops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '06:00', // closed at 06:00
        end: '07:00',
        items: [{ item: p001Item.itemId }],
      },
    ];
    const fixedStops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '11:00',
        items: [{ item: p001Item.itemId }],
      },
    ];
    const fake = new FakeModelClient([
      { toolCalls: manyCalls },
      { content: JSON.stringify({ stops: badStops }) },
      { content: JSON.stringify({ stops: fixedStops }) },
    ]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.plan.toolCalls).toBe(12);
    expect(result.valid).toBe(true);
    expect(result.plan.stops[0]?.start).toBe('09:00');
  });

  it.each([1, 2])(
    'shares the repair limit with finalization after %i prior repairs',
    async (priorRepairs) => {
      const dataset = await loadDataset(EVAL_DATA_DIR);
      const req: EvalRequest = {
        id: 'r-shared-repair-limit',
        asOf: '2026-12-14',
        dates: ['2026-12-14'],
        hours: { from: '08:00', to: '18:00' },
        startingPoint: 'p014',
        budget: { kind: 'individual', amount: 300000 },
        interests: { me: ['history'] },
      };
      const invalidDraft = { content: '{"stops":[]}' };
      const fake = new FakeModelClient([
        ...Array.from({ length: priorRepairs }, () => invalidDraft),
        {
          toolCalls: Array.from({ length: 13 }, (_, index) => ({
            id: `search-${index + 1}`,
            name: 'search_places',
            arguments: '{}',
          })),
        },
        invalidDraft,
        invalidDraft,
        invalidDraft,
      ]);

      const result = await runEvalRequest(req, {
        modelClient: fake,
        dataset,
        catalog: catalogOf(dataset),
        weather: await loadEvalWeather(EVAL_DATA_DIR),
      });

      expect(fake.calls.filter((call) => call.tools === undefined)).toHaveLength(3 - priorRepairs);
      expect(result.repairRounds).toBe(2);
      expect(result.plan.toolCalls).toBe(12);
      expect(result.valid).toBe(false);
    },
  );

  it.each([0, 12])(
    'finalizes with matching calls and replies after %i earlier tool calls',
    async (earlierCalls) => {
      const dataset = await loadDataset(EVAL_DATA_DIR);
      const req: EvalRequest = {
        id: 'r-paired-tool-call-history',
        asOf: '2026-12-14',
        dates: ['2026-12-14'],
        hours: { from: '08:00', to: '18:00' },
        startingPoint: 'p014',
        budget: { kind: 'individual', amount: 300000 },
        interests: { me: ['history'] },
      };
      const calls = Array.from({ length: 13 }, (_, index) => ({
        id: `search-${index + 1}`,
        name: 'search_places',
        arguments: '{}',
      }));
      const toolBatches =
        earlierCalls === 0
          ? [{ toolCalls: calls }]
          : [{ toolCalls: calls.slice(0, earlierCalls) }, { toolCalls: calls.slice(earlierCalls) }];
      const fake = new FakeModelClient([...toolBatches, { content: '{"stops":[]}' }]);

      const result = await runEvalRequest(req, {
        modelClient: fake,
        dataset,
        catalog: catalogOf(dataset),
        weather: await loadEvalWeather(EVAL_DATA_DIR),
      });

      const messages = fake.calls.find((call) => call.tools === undefined)?.messages ?? [];
      const callIds = messages.flatMap((message) => message.toolCalls?.map(({ id }) => id) ?? []);
      const replyIds = messages
        .filter((message) => message.role === 'tool')
        .map((message) => message.toolCallId);
      expect(callIds).toEqual(calls.slice(0, 12).map(({ id }) => id));
      expect(replyIds).toEqual(callIds);
      expect(result.toolLog).toHaveLength(12);
      expect(result.limitReached).toBe('tool_calls');
    },
  );

  it('never leaves unanswered tool_calls in recovery messages after hitting 12-call limit', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const req: EvalRequest = {
      id: 'r-paired-tool-calls',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const manyCalls = Array.from({ length: 14 }, (_, i) => ({
      id: `c${i + 1}`,
      name: 'get_profile',
      arguments: JSON.stringify({ member: 'me' }),
    }));
    const validStops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '11:00',
        items: [{ item: p001Item.itemId }],
      },
    ];
    const fake = new FakeModelClient([
      { toolCalls: manyCalls },
      { content: JSON.stringify({ stops: validStops }) },
    ]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.limitReached).toBe('tool_calls');
    expect(result.plan.toolCalls).toBe(12);
    expect(result.valid).toBe(true);

    // Inspect the recovery call's messages: every assistant.toolCalls entry must have a
    // matching tool response message (OpenAI chat/completions rejects dangling tool_calls).
    const recoveryCall = fake.calls[1];
    expect(recoveryCall).toBeDefined();
    if (recoveryCall === undefined) return;
    const assistantToolIds = recoveryCall.messages
      .filter((m) => m.role === 'assistant' && m.toolCalls !== undefined)
      .flatMap((m) => (m.role === 'assistant' ? (m.toolCalls ?? []).map((c) => c.id) : []));
    const toolResponseIds = recoveryCall.messages
      .filter((m) => m.role === 'tool')
      .map((m) => (m.role === 'tool' ? m.toolCallId : ''));
    expect(assistantToolIds).toHaveLength(12);
    expect(toolResponseIds).toEqual(assistantToolIds);
  });

  it('writes a plan for every request in a batch even when the model throws an error', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const fake = new FakeModelClient([
      { toolCalls: [{ id: 'c1', name: 'search_places', arguments: '{}' }] },
      () => {
        throw new ModelClientError('invalid_response', 'Upstream model gateway failed.');
      },
      {
        content: JSON.stringify({
          stops: [
            {
              date: '2026-12-14',
              place: 'p001',
              start: '09:00',
              end: '10:30',
              items: [{ item: p001Item.itemId }],
            },
          ],
        }),
      },
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'atp-eval-err-batch-'));
    try {
      const reqPath = join(dir, 'requests.jsonl');
      const plansPath = join(dir, 'plans.jsonl');
      const toolsPath = join(dir, 'tool-log.jsonl');
      const req1 = {
        id: 'r-err-1',
        asOf: '2026-12-14',
        dates: ['2026-12-14'],
        hours: { from: '08:00', to: '18:00' },
        startingPoint: 'p014',
        budget: { kind: 'individual', amount: 300000 },
        interests: { me: ['history'] },
      };
      const req2 = { ...req1, id: 'r-ok-2' };
      writeFileSync(reqPath, `${JSON.stringify(req1)}\n${JSON.stringify(req2)}\n`, 'utf8');

      const summary = await runEvalBatch({
        dataDir: EVAL_DATA_DIR,
        requestsPath: reqPath,
        plansPath,
        toolsPath,
        modelClient: fake,
      });

      expect(summary.totalRequests).toBe(2);
      expect(summary.validPlans).toBe(1);
      expect(summary.totalToolCalls).toBe(1);

      const planLines = readFileSync(plansPath, 'utf8')
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as {
              requestId: string;
              stops: unknown[];
              perPersonCost: Record<string, number>;
              toolCalls: number;
            },
        );
      expect(planLines).toHaveLength(2);
      expect(planLines[0]).toMatchObject({
        requestId: 'r-err-1',
        stops: [],
        perPersonCost: { me: 0 },
        toolCalls: 1,
      });
      expect(planLines[1]).toMatchObject({
        requestId: 'r-ok-2',
        perPersonCost: { me: p001Item.priceVnd },
        toolCalls: 0,
      });
      expect(planLines[1]?.stops).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the best non-over-budget draft when a later repair turn fails with a model error', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const p001Item = dataset.menuOf('p001')[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const draftStops = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '06:00',
        end: '07:00',
        items: [{ item: p001Item.itemId }],
      },
    ];
    const req: EvalRequest = {
      id: 'r-draft-before-error',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const fake = new FakeModelClient([
      { content: JSON.stringify({ stops: draftStops }) },
      () => {
        throw new ModelClientError('http_error', 'OpenRouter returned HTTP 402.', 402);
      },
    ]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.plan.requestId).toBe('r-draft-before-error');
    expect(result.plan.stops).toEqual(draftStops);
    expect(result.plan.perPersonCost).toEqual({ me: p001Item.priceVnd });
  });

  it('never returns a draft that exceeds a member cap or group total', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    const paidItem = dataset.menuOf('p001').find((item) => item.priceVnd > 0);
    expect(paidItem).toBeDefined();
    if (paidItem === undefined) return;

    const overCapStop = [
      {
        date: '2026-12-14',
        place: 'p001',
        start: '09:00',
        end: '10:30',
        items: [{ item: paidItem.itemId }],
      },
    ];
    const req: EvalRequest = {
      id: 'r-never-over-cap',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: {
        kind: 'group',
        total: paidItem.priceVnd * 4,
        members: [{ id: 'm1', cap: paidItem.priceVnd - 1 }, { id: 'm2' }],
      },
      interests: { m1: ['history'], m2: ['culture'] },
    };

    const overCapReply = { content: JSON.stringify({ stops: overCapStop }) };
    const fake = new FakeModelClient([overCapReply, overCapReply, overCapReply]);

    const result = await runEvalRequest(req, { modelClient: fake, dataset, catalog, weather });
    expect(result.plan.stops).toEqual([]);
    expect(result.plan.perPersonCost).toEqual({ m1: 0, m2: 0 });
    expect(
      result.violations.some(
        (v) => v.rule === 'OVER_CAP' || v.rule === 'OVER_TOTAL' || v.rule === 'OVER_AMOUNT',
      ),
    ).toBe(false);
  });

  describe('menu item ids', () => {
    // The failure of CI run 52211703334 on d03: 12 tool calls, then ids made up by pattern.
    const D03: EvalRequest = {
      id: 'r-invented-items',
      asOf: '2026-12-14',
      dates: ['2026-12-15'],
      hours: { from: '09:00', to: '20:00' },
      startingPoint: 'p017',
      budget: {
        kind: 'group',
        total: 900000,
        members: [{ id: 'm1', cap: 200000 }, { id: 'm2', cap: 400000 }, { id: 'm3' }],
      },
      interests: { m1: ['art'], m2: ['food'], m3: ['shopping', 'entertainment'] },
    };
    const stopsWith = (first: string, second: string, third: string) => [
      { date: '2026-12-15', place: 'p003', start: '09:30', end: '11:00', items: [{ item: first }] },
      {
        date: '2026-12-15',
        place: 'p111',
        start: '11:30',
        end: '13:00',
        items: [{ item: second }],
      },
      { date: '2026-12-15', place: 'p082', start: '13:30', end: '15:00', items: [{ item: third }] },
    ];
    const reply = (stops: unknown) => ({ content: JSON.stringify({ stops }) });
    const thirteenCalls = {
      toolCalls: Array.from({ length: 13 }, (_, index) => ({
        id: `travel-${index + 1}`,
        name: 'get_travel_time',
        arguments: '{"from":"p017","to":"p003"}',
      })),
    };
    const invented = stopsWith('p003-1', 'p111-1', 'p082-1');

    async function run(steps: ConstructorParameters<typeof FakeModelClient>[0]) {
      const dataset = await loadDataset(EVAL_DATA_DIR);
      const catalog = catalogOf(dataset);
      const fake = new FakeModelClient(steps);
      const result = await runEvalRequest(D03, {
        modelClient: fake,
        dataset,
        catalog,
        weather: await loadEvalWeather(EVAL_DATA_DIR),
      });
      return { catalog, fake, result };
    }

    it('shows the model only item ids that exist in the dataset', async () => {
      const { catalog, fake } = await run([reply([]), reply([]), reply([])]);
      const firstCall = fake.calls[0];
      const shown = JSON.stringify([firstCall?.messages, firstCall?.tools]);
      const ids = shown.match(/\bp\d{3}-\w+/g) ?? [];

      expect(ids.length).toBeGreaterThan(0);
      expect(ids.filter((id) => catalog.menuItem(id) === undefined)).toEqual([]);
    });

    it('sends the real menu with the repair request, so the model can fix ids after 12 calls', async () => {
      const { fake, result } = await run([
        thirteenCalls,
        reply(invented),
        ({ messages }) => {
          // This fake knows only the ids that the repair request gives.
          const feedback = messages.at(-1)?.content ?? '';
          const itemOf = (place: string) =>
            new RegExp(`\\b${place}-m\\d+\\b`).exec(feedback)?.[0] ?? `${place}-1`;
          return reply(stopsWith(itemOf('p003'), itemOf('p111'), itemOf('p082')));
        },
        reply(invented),
      ]);

      expect(result.violations).toEqual([]);
      expect(result.plan.stops).toEqual(stopsWith('p003-m1', 'p111-m1', 'p082-m1'));
      expect(result.plan.perPersonCost).toEqual({ m1: 140000, m2: 140000, m3: 140000 });
      expect(result.plan.toolCalls).toBe(12);
      expect(result.repairRounds).toBe(1);
      expect(fake.calls).toHaveLength(3);
    });

    it.each([
      ['ids that do not exist', invented],
      // The failure of CI run 50979542272 on d08: a real id, at the wrong place.
      ['ids of another place', stopsWith('p082-m1', 'p082-m1', 'p003-m1')],
    ])('never returns %s, and never reports that plan as valid', async (_name, stops) => {
      const { result } = await run([thirteenCalls, reply(stops), reply(stops), reply(stops)]);

      expect(result.plan.stops.map((stop) => stop.place)).toEqual(['p003', 'p111', 'p082']);
      expect(result.plan.stops.flatMap((stop) => stop.items)).toEqual([]);
      expect(result.valid).toBe(false);
      expect(result.repairRounds).toBe(2);
      expect(result.plan.toolCalls).toBe(12);
    });

    it('prefers a complete draft to an earlier draft that lost an invented item', async () => {
      const partly = stopsWith('p003-m1', 'p111-m1', 'p082-m1').map((stop, index) =>
        index === 0 ? { ...stop, items: [...stop.items, { item: 'p003-1' }] } : stop,
      );
      const complete = stopsWith('p003-m2', 'p111-m3', 'p082-m1');
      const { result } = await run([thirteenCalls, reply(partly), reply(complete)]);

      expect(result.plan.stops).toEqual(complete);
      expect(result.valid).toBe(true);
    });
  });
});
