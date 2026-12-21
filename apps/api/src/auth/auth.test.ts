import { describe, expect, it } from 'vitest';
import { Sealer } from './crypto.ts';
import { safePath } from './plugin.ts';

const KEY = 'k'.repeat(64);

describe('safePath', () => {
  it.each(['/', '/users?search=a', '/roles/1'])('keeps %s', (path) => {
    expect(safePath(path)).toBe(path);
  });

  it.each([
    undefined,
    '',
    'users',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/.//evil.example',
    '/x/..//evil.example',
    '/\t/evil.example',
  ])('turns %j into the start page', (path) => {
    expect(safePath(path)).toBe('/');
  });
});

describe('Sealer', () => {
  it('round-trips and never repeats a ciphertext', () => {
    const sealer = new Sealer(KEY, 'test');
    const [a, b] = [sealer.seal({ n: 1 }), sealer.seal({ n: 1 })];
    expect(sealer.open(a)).toEqual({ n: 1 });
    expect(a.equals(b)).toBe(false);
  });

  it('rejects altered data, other purposes and garbage', () => {
    const sealer = new Sealer(KEY, 'test');
    const sealed = sealer.seal('secret');
    const altered = Buffer.from(sealed);
    altered[altered.length - 1] = (altered.at(-1) ?? 0) ^ 1;
    expect(sealer.open(altered)).toBeUndefined();
    expect(new Sealer(KEY, 'other').open(sealed)).toBeUndefined();
    expect(sealer.open(Buffer.alloc(0))).toBeUndefined();
  });

  it('refuses a weak key', () => {
    expect(() => new Sealer('short', 'test')).toThrow();
  });
});
