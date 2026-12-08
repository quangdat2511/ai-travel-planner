import { z } from 'zod';
import type { AccountRepository } from '../auth/accounts.js';
import { characters, MAX_VND } from '../http/body.js';
import type { GroupRepository } from './repository.js';

// The seed file of the test groups (#18): a JSON array of groups. A member is the email of an
// account that `npm run seed:accounts` made. A second run updates the group of the owner that has
// the same name, so it never makes a second group. The seed never removes a member.

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const money = z.number().int().min(0).max(MAX_VND).nullable();

const groupSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .refine((name) => characters(name) <= 60, 'Use 60 characters at most.'),
    budgetVnd: money,
    owner: email,
    members: z.array(z.strictObject({ email, spendingCapVnd: money })).min(1),
  })
  .superRefine((group, ctx) => {
    const seen = new Set<string>();
    group.members.forEach((member, index) => {
      if (seen.has(member.email)) {
        ctx.addIssue({
          code: 'custom',
          path: ['members', index, 'email'],
          message: 'This email is twice in the group.',
        });
      }
      seen.add(member.email);
    });
    if (!seen.has(group.owner)) {
      ctx.addIssue({ code: 'custom', path: ['owner'], message: 'The owner must be a member.' });
    }
  });

export type GroupSeedEntry = z.output<typeof groupSchema>;

/** Reads the parsed JSON of a group seed file. The error names each wrong field. */
export function parseGroupSeedFile(json: unknown): GroupSeedEntry[] {
  const result = z.array(groupSchema).safeParse(json);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`,
    );
    throw new Error(`The group seed file is not valid:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

export interface GroupSeedDeps {
  accounts: AccountRepository;
  groups: GroupRepository;
  now: () => Date;
  newId: () => string;
}

export interface SeededGroup {
  id: string;
  name: string;
  members: number;
}

export async function seedGroups(
  entries: readonly GroupSeedEntry[],
  deps: GroupSeedDeps,
): Promise<SeededGroup[]> {
  // Every email needs an account before the seed writes anything.
  const ids = new Map<string, string>();
  const missing: string[] = [];
  for (const [groupIndex, group] of entries.entries()) {
    for (const [memberIndex, member] of group.members.entries()) {
      if (ids.has(member.email)) continue;
      const found = await deps.accounts.findForSignIn(member.email);
      if (found === null) missing.push(`${String(groupIndex)}.members.${String(memberIndex)}`);
      else ids.set(member.email, found.account.id);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `No account has the email of ${missing.join(', ')}. Run npm run seed:accounts first.`,
    );
  }
  const idOf = (address: string): string => {
    const id = ids.get(address);
    if (id === undefined) throw new Error('No account id for a member.');
    return id;
  };

  const seeded: SeededGroup[] = [];
  for (const group of entries) {
    const ownerId = idOf(group.owner);
    const now = deps.now();
    const existing = (await deps.groups.listForMember(ownerId)).find(
      (item) => item.ownerId === ownerId && item.name === group.name,
    );
    let groupId: string;
    if (existing === undefined) {
      const created = await deps.groups.create({
        id: deps.newId(),
        name: group.name,
        budgetVnd: group.budgetVnd,
        ownerId,
        createdAt: now,
      });
      groupId = created.id;
    } else {
      groupId = existing.id;
      await deps.groups.update(groupId, { budgetVnd: group.budgetVnd });
    }

    // The owner is the first member from the start. The others join in the order of the file.
    for (const member of group.members) {
      const userId = idOf(member.email);
      if (userId !== ownerId) await deps.groups.addMember(groupId, userId, now);
      await deps.groups.setSpendingCap(groupId, userId, member.spendingCapVnd);
    }
    const stored = await deps.groups.find(groupId);
    seeded.push({ id: groupId, name: group.name, members: stored?.members.length ?? 0 });
  }
  return seeded;
}
