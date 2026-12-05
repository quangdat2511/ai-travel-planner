import { z } from 'zod';
import { INTERESTS } from '../places/catalog.js';
import type { Account, AccountRepository } from './accounts.js';
import type { PasswordHasher } from './passwords.js';
import { ROLES } from './sessions.js';

// The seed file of the test accounts (#18): a JSON array of accounts. The seed makes each account,
// or updates the account that has the email. It never prints a password.

const entrySchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  displayName: z.string().trim().min(1).max(60),
  password: z.string().min(8).max(128),
  role: z.enum(ROLES),
  interests: z
    .array(z.enum(INTERESTS))
    .refine((list) => new Set(list).size === list.length, 'An interest is in the list twice.'),
});

const fileSchema = z.array(entrySchema).superRefine((entries, ctx) => {
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    if (seen.has(entry.email)) {
      ctx.addIssue({
        code: 'custom',
        path: [index, 'email'],
        message: 'This email is twice in the file.',
      });
    }
    seen.add(entry.email);
  });
});

export type SeedEntry = z.output<typeof entrySchema>;

/** Reads the parsed JSON of a seed file. The error names each wrong field, never its value. */
export function parseSeedFile(json: unknown): SeedEntry[] {
  const result = fileSchema.safeParse(json);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`,
    );
    throw new Error(`The seed file is not valid:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

export interface SeedDeps {
  accounts: AccountRepository;
  passwords: PasswordHasher;
  now: () => Date;
  newId: () => string;
}

export async function seedAccounts(
  entries: readonly SeedEntry[],
  deps: SeedDeps,
): Promise<Pick<Account, 'email' | 'id' | 'role'>[]> {
  const seeded: Pick<Account, 'email' | 'id' | 'role'>[] = [];
  for (const entry of entries) {
    const account = await deps.accounts.upsertByEmail({
      id: deps.newId(),
      email: entry.email,
      displayName: entry.displayName,
      passwordHash: await deps.passwords.hash(entry.password),
      role: entry.role,
      interests: entry.interests,
      createdAt: deps.now(),
    });
    seeded.push({ email: account.email, id: account.id, role: account.role });
  }
  return seeded;
}
