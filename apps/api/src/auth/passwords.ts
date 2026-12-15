import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Passwords are stored as scrypt hashes, a slow hash that also needs much memory.
// A stored value is scrypt$N$r$p$<salt>$<hash>, with the salt and the hash in base64url.
// The cost is in the value, so a later change of cost keeps the old hashes working.

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
}

export interface ScryptCost {
  /** CPU and memory cost, a power of 2. */
  N: number;
  r: number;
  p: number;
}

/** About 32 MiB of memory and a tenth of a second for each hash. */
export const PRODUCTION_SCRYPT: ScryptCost = { N: 2 ** 15, r: 8, p: 1 };

const KEY_BYTES = 32;
const SALT_BYTES = 16;
const MAX_N = 2 ** 20;
const STORED =
  /^scrypt\$(\d{1,8})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

export function scryptHasher(cost: ScryptCost = PRODUCTION_SCRYPT): PasswordHasher {
  return {
    async hash(password) {
      const salt = randomBytes(SALT_BYTES);
      const key = await derive(password, salt, cost);
      const { N, r, p } = cost;
      return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
    },

    async verify(password, stored) {
      const parsed = parse(stored);
      if (parsed === null) return false;
      const key = await derive(password, parsed.salt, parsed.cost);
      return timingSafeEqual(key, parsed.key);
    },
  };
}

function parse(stored: string): { cost: ScryptCost; salt: Buffer; key: Buffer } | null {
  const match = STORED.exec(stored);
  if (match === null) return null;
  const [, n = '', r = '', p = '', salt = '', key = ''] = match;
  const cost = { N: Number(n), r: Number(r), p: Number(p) };
  const powerOf2 = cost.N >= 2 && (cost.N & (cost.N - 1)) === 0;
  if (!powerOf2 || cost.N > MAX_N || cost.r < 1 || cost.p < 1) return null;
  return { cost, salt: Buffer.from(salt, 'base64url'), key: Buffer.from(key, 'base64url') };
}

function derive(password: string, salt: Buffer, { N, r, p }: ScryptCost): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // scrypt needs about 128 * N * r bytes. maxmem leaves room above that.
    scrypt(password, salt, KEY_BYTES, { N, r, p, maxmem: 256 * N * r }, (error, key) => {
      if (error === null) resolve(key);
      else reject(error);
    });
  });
}
export const RESET_LIFETIME_MS = 30 * 60_000;
export const RESET_COOLDOWN_MS = 5 * 60_000;
