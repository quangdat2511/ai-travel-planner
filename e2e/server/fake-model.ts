import { createServer, type IncomingMessage, type Server } from 'node:http';

// A fake of the OpenRouter endpoint `POST /chat/completions`. The server under test calls it over
// HTTP with the real model client, so a test never reaches a real model (CLAUDE.md, Never).
//
// It behaves like a model: it knows only the messages and the tool results of the request. A test
// picks a behavior with `POST /__behavior`, and reads every request with `GET /__requests`.

export const BEHAVIORS = [
  /** Proposes checked places, and builds a schedule that passes V1 to V5. */
  'good',
  /** First puts an outdoor stop in the rain (V5), then repairs it. */
  'rain-then-good',
  /** Always spends more than the lowest cap, and reports a false total of its own. */
  'ignores-caps',
  /** Leaves out the pinned places, and uses a place that the user removed. */
  'ignores-choice',
  /** Calls a tool in every answer, so it never finishes. */
  'endless-tools',
  /** Never answers with JSON. */
  'broken-json',
  /** Also proposes a place with no opening hours. */
  'proposes-incomplete',
  /** Answers HTTP 404, as OpenRouter did in the outage of 22 Dec 2026. */
  'down',
] as const;
export type Behavior = (typeof BEHAVIORS)[number];

interface Message {
  role: string;
  content: string | null;
  name?: string;
}
interface ChatRequest {
  model: string;
  messages: Message[];
}
interface Answer {
  content?: unknown;
  calls?: { name: string; args: unknown }[];
}

interface Interval {
  open: string;
  close: string;
}
interface KeptPlace {
  id: string;
  setting: 'indoor' | 'outdoor';
  openingHours: Record<string, Interval[]>;
}
interface MenuResult {
  placeId: string;
  items: { itemId: string; priceVnd: number }[];
}
interface Leg {
  fromPlaceId: string;
  toPlaceId: string;
  minutes: number | null;
}
interface Stop {
  placeId: string;
  arrive: string;
  leave: string;
  items: { memberId: string; itemId: string }[];
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** The data of every successful result of one tool, in the order of the calls. */
function resultsOf(messages: readonly Message[], tool: string): unknown[] {
  return messages
    .filter((message) => message.role === 'tool' && message.name === tool)
    .map((message) => (JSON.parse(message.content ?? '{}') as { data?: unknown }).data)
    .filter((data) => data !== undefined);
}

function minutes(clock: string): number {
  const [hour = 0, minute = 0] = clock.split(':').map(Number);
  return hour * 60 + minute;
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

function datesBetween(start: string, end: string): string[] {
  const dates: string[] = [];
  const day = new Date(`${start}T00:00:00Z`);
  while (day.toISOString().slice(0, 10) <= end) {
    dates.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return dates;
}

function hoursOn(place: KeptPlace, date: string): Interval[] {
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? 'mon';
  return place.openingHours[weekday] ?? [];
}

function propose(messages: readonly Message[], behavior: Behavior): Answer {
  if (behavior === 'broken-json') return { content: 'Here are some nice places!' };
  if (behavior === 'endless-tools') {
    return { calls: [{ name: 'search_places', args: { limit: 5 } }] };
  }
  const request = JSON.parse(messages[1]?.content ?? '{}') as { startDate: string };
  const [found] = resultsOf(messages, 'search_places') as {
    places: { id: string; name: string; type: string }[];
  }[];
  if (found === undefined) {
    return {
      calls: [
        { name: 'get_profile', args: {} },
        {
          name: 'search_places',
          args: {
            types: ['museum', 'landmark', 'religious_site'],
            openAt: { date: request.startDate, time: '10:00' },
            limit: 20,
          },
        },
      ],
    };
  }
  const chosen = found.places.slice(0, 10).map((place) => ({ id: place.id, type: place.type }));
  if (behavior === 'proposes-incomplete') {
    chosen.unshift({ id: INCOMPLETE_PLACE_ID, type: 'museum' });
  }
  return {
    content: {
      places: chosen.map((place, index) => ({
        placeId: place.id,
        score: 9.5 - index * 0.5,
        reason: `Loại ${place.type}, mở cửa lúc 10:00.`,
      })),
      dayFrame: 'Buổi sáng xem bảo tàng, buổi chiều đi dạo.',
    },
  };
}

function build(messages: readonly Message[], behavior: Behavior): Answer {
  if (behavior === 'broken-json') return { content: 'The schedule is ready.' };
  if (behavior === 'endless-tools') {
    return { calls: [{ name: 'get_weather', args: { startDate: '2030-01-01' } }] };
  }
  const request = JSON.parse(messages[1]?.content ?? '{}') as {
    startDate: string;
    endDate: string;
    keptPlaces: KeptPlace[];
    pinnedPlaceIds: string[];
    removedPlaceIds: string[];
    spending: { capsVnd: Record<string, number | null> };
  };
  const dates = datesBetween(request.startDate, request.endDate);
  if (behavior === 'ignores-choice') {
    const [placeId = OUTDOOR_PLACE_ID] = request.removedPlaceIds;
    const stops = [{ placeId, arrive: '10:00', leave: '11:00', items: [] }];
    return { content: { schedule: { days: dates.map((date) => ({ date, stops })) } } };
  }
  const pinned = request.keptPlaces.filter((p) => request.pinnedPlaceIds.includes(p.id));
  const others = request.keptPlaces.filter(
    (p) => p.setting === 'indoor' && !request.pinnedPlaceIds.includes(p.id),
  );
  const chosen = [...pinned, ...others].slice(0, Math.max(pinned.length, dates.length * 2));
  const ids = chosen.map((place) => place.id);

  const [menus] = resultsOf(messages, 'get_menu') as { menus: MenuResult[] }[];
  const [travel] = resultsOf(messages, 'get_travel_time') as { pairs: Leg[] }[];
  if (menus === undefined || travel === undefined) {
    return {
      calls: [
        { name: 'get_menu', args: { placeIds: ids } },
        { name: 'get_travel_time', args: { placeIds: ids, allPairs: true } },
        {
          name: 'get_weather',
          args: { startDate: request.startDate, endDate: request.endDate },
        },
      ],
    };
  }

  const members = Object.keys(request.spending.capsVnd);
  const days = dates.map((date) => ({ date, stops: [] as Stop[] }));
  chosen.forEach((place, index) => {
    const day = days[index % days.length];
    if (day === undefined) return;
    const previous = day.stops.at(-1);
    const leg = travel.pairs.find(
      (pair) => pair.fromPlaceId === previous?.placeId && pair.toPlaceId === place.id,
    );
    const earliest =
      previous === undefined ? 9 * 60 : minutes(previous.leave) + (leg?.minutes ?? 60) + 5;
    const open = hoursOn(place, day.date).find(
      (interval) => Math.max(earliest, minutes(interval.open)) + 60 <= minutes(interval.close),
    );
    if (open === undefined) return;
    const arrive = Math.max(earliest, minutes(open.open));
    const items = [...(menus.menus.find((menu) => menu.placeId === place.id)?.items ?? [])].sort(
      (a, b) => a.priceVnd - b.priceVnd,
    );
    // The cheapest item with a price, so that a plan costs money.
    const paid = items.find((entry) => entry.priceVnd > 0) ?? items[0];
    const item = behavior === 'ignores-caps' ? items.at(-1) : paid;
    day.stops.push({
      placeId: place.id,
      arrive: clock(arrive),
      leave: clock(arrive + 60),
      items:
        item === undefined ? [] : members.map((memberId) => ({ memberId, itemId: item.itemId })),
    });
  });

  const repairing = messages.some(
    (message) => message.role === 'user' && message.content?.includes('issues that must be fixed'),
  );
  if (behavior === 'rain-then-good' && !repairing) {
    // An outdoor place in the afternoon. On the rainy day of the server, this breaks V5.
    const stops = [{ placeId: OUTDOOR_PLACE_ID, arrive: '14:00', leave: '15:00', items: [] }];
    return { content: { schedule: { days: days.map((day) => ({ date: day.date, stops })) } } };
  }
  if (resultsOf(messages, 'validate_plan').length === 0) {
    return {
      calls: [
        { name: 'compute_cost', args: { plan: { days } } },
        { name: 'validate_plan', args: { plan: { days } } },
      ],
    };
  }
  return {
    content: {
      schedule: { days, ...(behavior === 'ignores-caps' ? { totalVnd: 1000 } : {}) },
    },
  };
}

function scoreCompanions(messages: readonly Message[]): Answer {
  const request = JSON.parse(messages[1]?.content ?? '{}') as {
    candidates: { index: number }[];
  };
  return {
    content: {
      scores: request.candidates.map(({ index }) => ({
        index,
        score: 87,
        reason: 'Cả hai cùng thích khám phá thành phố.',
      })),
    },
  };
}

/** One request of the agent command (`npm run eval:agent`). */
function evalPlan(messages: readonly Message[], behavior: Behavior): Answer {
  const search = messages.find(
    (message) => message.role === 'tool' && message.name === 'search_places',
  );
  if (search === undefined) return { calls: [{ name: 'search_places', args: {} }] };
  const { firstStopOptions } = JSON.parse(search.content ?? '{}') as {
    firstStopOptions: {
      date: string;
      options: { place: string; from: string; to: string; item: string }[];
    }[];
  };
  const stops = firstStopOptions.flatMap(({ date, options }) => {
    const option = options[0];
    if (option === undefined) return [];
    const place = behavior === 'good' ? option.place : 'p999';
    return [{ date, place, start: option.from, end: option.to, items: [{ item: option.item }] }];
  });
  return { content: { stops } };
}

function answerOf(messages: readonly Message[], behavior: Behavior): Answer {
  const system = messages[0]?.content ?? '';
  if (system.includes('CLI eval mode')) return evalPlan(messages, behavior);
  if (system.includes('travel planning assistant')) return propose(messages, behavior);
  if (system.includes('travel schedule builder')) return build(messages, behavior);
  if (system.includes('travel companion compatibility')) return scoreCompanions(messages);
  throw new Error(`The fake model does not know this system prompt: ${system.slice(0, 80)}`);
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** A place of the server under test that has no opening hours (rule P4). */
export const INCOMPLETE_PLACE_ID = 'e2e-no-hours';
/** Phố đi bộ Nguyễn Huệ: outdoors, and open all day on every weekday. */
export const OUTDOOR_PLACE_ID = 'p017';

export function createFakeModel(): Server {
  let behavior: Behavior = 'good';
  let requests: string[] = [];
  let callId = 0;

  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    void (async () => {
      const body = await bodyOf(req);
      if (req.url === '/__behavior') {
        behavior = body as Behavior;
        requests = [];
        send(200, { behavior });
        return;
      }
      if (req.url === '/__requests') {
        send(200, requests);
        return;
      }
      requests.push(body);
      if (behavior === 'down') {
        send(404, { error: { message: 'No endpoints found for this model.' } });
        return;
      }
      const request = JSON.parse(body) as ChatRequest;
      const answer = answerOf(request.messages, behavior);
      const content = answer.content ?? null;
      send(200, {
        model: request.model,
        choices: [
          {
            finish_reason: answer.calls === undefined ? 'stop' : 'tool_calls',
            message: {
              role: 'assistant',
              content:
                content === null || typeof content === 'string' ? content : JSON.stringify(content),
              tool_calls: (answer.calls ?? []).map((call) => ({
                id: `call-${String((callId += 1))}`,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            },
          },
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, cost: 0.0001 },
      });
    })().catch((error: unknown) => {
      send(400, { error: { message: String(error) } });
    });
  });
}
