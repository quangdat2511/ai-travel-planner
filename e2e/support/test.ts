import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import type { Plan, PlanSchedule } from '../../apps/web/src/api/plans.js';
import { startServer, type TestServer } from './server.js';

export { expect };
export type { Plan, PlanSchedule };

export interface ApiAnswer<T = unknown> {
  status: number;
  body: T;
}

/** A person with an own browser window. `call` sends a direct request with the same session. */
export interface Person {
  id: string;
  name: string;
  email: string;
  page: Page;
  call: <T = unknown>(method: string, path: string, body?: unknown) => Promise<ApiAnswer<T>>;
}

export interface Group {
  id: string;
  name: string;
}

interface TestFixtures {
  /** A browser window with no session. */
  visitor: Person;
  /** Makes an account, and opens a window that is signed in to it. */
  signUp: (name: string) => Promise<Person>;
  /** Opens a window that is signed in to a seeded account. */
  signInAs: (role: 'business' | 'admin') => Promise<Person>;
}

const PASSWORD = 'a pass phrase for tests';

export const test = base.extend<TestFixtures & { cleanModel: undefined }, { server: TestServer }>({
  server: [
    // Playwright reads the first parameter, so it must be an object pattern.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const server = await startServer();
      await use(server);
      await server.stop();
    },
    { scope: 'worker' },
  ],
  cleanModel: [
    async ({ server }, use) => {
      await server.setModel('good');
      await use(undefined);
    },
    { auto: true },
  ],
  visitor: async ({ browser, server }, use) => {
    const context = await openContext(browser, server);
    await use(await personOf(context, { id: '', name: '', email: '' }));
    await context.close();
  },
  signUp: async ({ browser, server }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (name) => {
      const context = await openContext(browser, server);
      contexts.push(context);
      const email = `${crypto.randomUUID()}@example.test`;
      const answer = await context.request.post('/v1/auth/sign-up', {
        data: { email, password: PASSWORD, displayName: name },
      });
      expect(answer.status()).toBe(201);
      const { account } = (await answer.json()) as { account: { id: string } };
      return personOf(context, { id: account.id, name, email });
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
  signInAs: async ({ browser, server }, use) => {
    const people: Person[] = [];
    await use(async (role) => {
      const person = await signIn(browser, server, role);
      people.push(person);
      return person;
    });
    await Promise.all(people.map((person) => person.page.context().close()));
  },
});

async function openContext(browser: Browser, server: TestServer): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: server.url });
  // The place page embeds a map of openstreetmap.org. The tests never leave this machine.
  await context.route(
    (url) => url.origin !== server.url,
    (route) => route.abort(),
  );
  return context;
}

/** Opens a window that is signed in to a seeded account of this server. */
export async function signIn(
  browser: Browser,
  server: TestServer,
  role: 'business' | 'admin',
): Promise<Person> {
  const context = await openContext(browser, server);
  const email = `${role}@example.test`;
  const answer = await context.request.post('/v1/auth/sign-in', {
    data: { email, password: PASSWORD },
  });
  expect(answer.status()).toBe(200);
  const { account } = (await answer.json()) as { account: { id: string; displayName: string } };
  return personOf(context, { id: account.id, name: account.displayName, email });
}

async function personOf(
  context: BrowserContext,
  account: Pick<Person, 'id' | 'name' | 'email'>,
): Promise<Person> {
  return {
    ...account,
    page: await context.newPage(),
    call: async (method, path, body) => {
      const answer = await context.request.fetch(path, {
        method,
        ...(body === undefined ? {} : { data: body }),
      });
      const text = await answer.text();
      return { status: answer.status(), body: (text === '' ? null : JSON.parse(text)) as never };
    },
  };
}

/** `person.call`, and the test stops here if the answer is not a success. */
export async function done<T>(answer: Promise<ApiAnswer<T>>): Promise<T> {
  const { status, body } = await answer;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
}

/** The last part of a problem type, such as `plan-invalid` (RFC 9457). */
export function problemOf(answer: ApiAnswer): string {
  return ((answer.body as { type?: string } | null)?.type ?? '').split('/').at(-1) ?? '';
}

/** A group through the API, for the tests that are not about groups. */
export async function makeGroup(
  owner: Person,
  others: readonly Person[],
  options: { budgetVnd?: number; caps?: readonly (number | null)[] } = {},
): Promise<Group> {
  const group = await done(
    owner.call<Group>('POST', '/v1/groups', {
      name: `Nhóm của ${owner.name}`,
      budgetVnd: options.budgetVnd ?? 4_000_000,
    }),
  );
  const invite = await done(
    owner.call<{ token: string }>('POST', `/v1/groups/${group.id}/invites`),
  );
  for (const person of others) {
    await done(person.call('POST', `/v1/invites/${invite.token}/accept`));
  }
  for (const [index, person] of [owner, ...others].entries()) {
    const spendingCapVnd = options.caps?.[index] ?? null;
    await done(
      person.call('PUT', `/v1/groups/${group.id}/members/${person.id}/spending-cap`, {
        spendingCapVnd,
      }),
    );
  }
  return group;
}

/** Fills the form of the planning page for one day, and asks the agent for places. */
export async function askForPlaces(person: Person, date: string, notes = ''): Promise<void> {
  const { page } = person;
  await page.goto('/plans');
  await page.getByLabel('Ngày bắt đầu').fill(date);
  await page.getByLabel('Ngày kết thúc').fill(date);
  await page.getByLabel('Yêu cầu / sở thích thêm').fill(notes);
  await page.getByRole('button', { name: 'Gợi ý 8–12 địa điểm' }).click();
}

/** The newest plan that this person can see in the trips of the group. */
export async function newestPlan(person: Person, group: Group): Promise<Plan> {
  const trips = await done(
    person.call<{ items: { id: string }[] }>('GET', `/v1/groups/${group.id}/trips`),
  );
  const plans = await done(
    person.call<{ items: Plan[] }>('GET', `/v1/trips/${trips.items.at(-1)?.id ?? ''}/plans`),
  );
  const plan = plans.items.at(-1);
  if (plan === undefined) throw new Error('This person sees no plan.');
  return plan;
}

/** A plan of a new trip through the API. A manual plan starts as an empty draft. */
export async function startPlan(
  person: Person,
  group: Group,
  date: string,
  mode: 'agent' | 'manual',
  endDate = date,
): Promise<Plan> {
  const trip = await done(
    person.call<{ id: string }>('POST', `/v1/groups/${group.id}/trips`, {
      title: 'Chuyến đi thử',
      startDate: date,
      endDate,
    }),
  );
  return done(person.call<Plan>('POST', `/v1/trips/${trip.id}/plans`, { mode }));
}

/** One day with these stops. Every place of `VALID_STOPS` is open at 09:00 on every weekday. */
export function scheduleOf(date: string, stops: PlanSchedule['days'][number]['stops']) {
  return { days: [{ date, stops }] } satisfies PlanSchedule;
}

/** Two stops in Quận 1 and Quận 3 with free tickets for each member: V1 to V5 accept them. */
export function validStops(memberIds: readonly string[]): PlanSchedule['days'][number]['stops'] {
  return [
    {
      placeId: 'p001', // Bảo tàng Chứng tích Chiến tranh
      arrive: '09:00',
      leave: '10:00',
      items: memberIds.map((memberId) => ({ memberId, itemId: 'p001-m3' })),
    },
    {
      placeId: 'p014', // Bưu điện Trung tâm Sài Gòn
      arrive: '11:00',
      leave: '12:00',
      items: memberIds.map((memberId) => ({ memberId, itemId: 'p014-m1' })),
    },
  ];
}

/** A saved manual plan with `validStops`, through the API. */
export async function savedPlan(
  person: Person,
  group: Group,
  date: string,
  memberIds: readonly string[],
): Promise<Plan> {
  const plan = await startPlan(person, group, date, 'manual');
  return done(
    person.call<Plan>('POST', `/v1/plans/${plan.id}/save`, {
      schedule: scheduleOf(date, validStops(memberIds)),
    }),
  );
}
