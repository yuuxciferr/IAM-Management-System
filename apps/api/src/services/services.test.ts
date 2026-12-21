import { createAppInput, redirectUri, username } from '@iam/contracts';
import { describe, expect, it } from 'vitest';
import { findDrift } from './directory.ts';
import { temporaryPassword } from './users.ts';

const person = (uid: string, locked = false) => ({ uid, dn: `uid=${uid}`, locked });

describe('findDrift', () => {
  it('is silent when both sides agree', () => {
    const drift = findDrift(
      [person('Ann'), person('bob', true)],
      [{ name: 'it', dn: '' }],
      [
        { username: 'ann', enabled: true },
        { username: 'bob', enabled: false },
      ],
      [{ name: 'it', path: '/it' }],
    );
    expect(drift).toEqual([]);
  });

  it('reports every kind of difference', () => {
    const drift = findDrift(
      [person('locked', true), person('open'), person('new')],
      [{ name: 'fresh', dn: '' }],
      [
        { username: 'locked', enabled: true },
        { username: 'open', enabled: false },
        { username: 'gone', enabled: true },
      ],
      [{ name: 'orphan', path: '/orphan' }],
    );
    expect(drift.map((d) => [d.kind, d.name])).toEqual([
      ['lock-mismatch', 'locked'],
      ['lock-mismatch', 'open'],
      ['user-missing-in-directory', 'gone'],
      ['user-not-imported', 'new'],
      ['group-not-imported', 'fresh'],
      ['group-missing-in-directory', '/orphan'],
    ]);
  });
});

describe('input rules', () => {
  it.each(['https://app.example.org/cb', 'http://localhost:3000/cb'])('accepts redirect URI %s', (uri) => {
    expect(redirectUri.safeParse(uri).success).toBe(true);
  });
  it.each([
    'http://app.example.org/cb',
    'https://*.example.org',
    'https://a.example/#x',
    'javascript:alert(1)',
    'x',
  ])('rejects redirect URI %s', (uri) => {
    expect(redirectUri.safeParse(uri).success).toBe(false);
  });
  it('only lets services go without a redirect URI', () => {
    const app = { clientId: 'app', name: 'App', redirectUris: [] };
    expect(createAppInput.safeParse({ ...app, type: 'service' }).success).toBe(true);
    expect(createAppInput.safeParse({ ...app, type: 'web' }).success).toBe(false);
  });
  it.each(['a,ou=x', 'a b', '*', 'service-account-x', '-a'])('rejects username %s', (value) => {
    expect(username.safeParse(value).success).toBe(false);
  });
});

it('temporary passwords satisfy the policy and differ', () => {
  const values = new Set(Array.from({ length: 200 }, temporaryPassword));
  expect(values.size).toBe(200);
  for (const value of values) expect(value).toMatch(/^([a-zA-Z3-9]{4}-){3}[a-zA-Z3-9]{4}$/);
});
