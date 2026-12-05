import { describe, expect, it } from 'vitest';
import { PRODUCTION_SCRYPT, scryptHasher } from '../../src/auth/passwords.js';

const fast = scryptHasher({ N: 1024, r: 8, p: 1 });
const PASSWORD = 'correct horse battery';

describe('scryptHasher', () => {
  it('writes the cost, the salt and the hash, and never the password', async () => {
    const stored = await fast.hash(PASSWORD);
    expect(stored).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(stored).not.toContain(PASSWORD);
  });

  it('uses a new salt each time', async () => {
    expect(await fast.hash(PASSWORD)).not.toBe(await fast.hash(PASSWORD));
  });

  it('accepts the right password and refuses any other', async () => {
    const stored = await fast.hash(PASSWORD);
    expect(await fast.verify(PASSWORD, stored)).toBe(true);
    expect(await fast.verify('correct horse batterY', stored)).toBe(false);
    expect(await fast.verify(` ${PASSWORD}`, stored)).toBe(false);
    expect(await fast.verify('', stored)).toBe(false);
  });

  it('reads the cost from the stored hash, so a change of cost keeps old hashes working', async () => {
    const stored = await fast.hash(PASSWORD);
    const other = scryptHasher({ N: 2048, r: 8, p: 1 });
    expect(await other.verify(PASSWORD, stored)).toBe(true);
    expect(await other.hash(PASSWORD)).toMatch(/^scrypt\$2048\$/);
  });

  it.each([
    ['an empty string', ''],
    ['another algorithm', 'bcrypt$10$abc'],
    [
      'a cost that is not a power of 2',
      'scrypt$1000$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    ],
    [
      'a cost far too high',
      'scrypt$1073741824$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    ],
    ['a missing hash', 'scrypt$1024$8$1$AAAAAAAAAAAAAAAAAAAAAA$'],
  ])('refuses a stored value with %s', async (_name, stored) => {
    expect(await fast.verify(PASSWORD, stored)).toBe(false);
  });

  it('uses a slow cost in production', () => {
    expect(PRODUCTION_SCRYPT).toEqual({ N: 2 ** 15, r: 8, p: 1 });
  });
});
