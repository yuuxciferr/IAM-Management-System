import type { Permission } from '@iam/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from './auth/plugin.ts';
import type { KeycloakClient } from './keycloak/client.ts';
import type { RoleRep } from './keycloak/types.ts';
import { AccessPolicy, exceeding } from './policy.ts';

const API = 'client-api';
const MANAGEMENT = 'client-management';

/** Answers the Admin API calls the policy makes from a fixed table. */
function policyWith(responses: Record<string, unknown>) {
  const get = async (path: string, query?: { clientId?: string }) => {
    if (path === '/clients') return [{ id: query?.clientId === 'iam-api' ? API : MANAGEMENT }];
    if (!(path in responses)) throw new Error(`Unexpected call to ${path}`);
    return responses[path];
  };
  return new AccessPolicy({ get } as unknown as KeycloakClient);
}

const actor = (...permissions: Permission[]): Actor => ({
  id: 'actor',
  username: 'actor',
  name: 'Actor',
  email: '',
  permissions: new Set(permissions),
});
const permission = (name: string, containerId = API): RoleRep => ({
  id: name,
  name,
  containerId,
  clientRole: true,
});
const held = (base: string, permissions: string[], administrative: string[] = []) => ({
  [`${base}/role-mappings/clients/${API}/composite`]: permissions.map((p) => permission(p)),
  [`${base}/role-mappings/clients/${MANAGEMENT}/composite`]: administrative.map((p) =>
    permission(p, MANAGEMENT),
  ),
});

describe('exceeding', () => {
  it('lists what the target has and the actor lacks', () => {
    expect(exceeding(new Set(['users:read']), new Set(['users:read', 'audit:read']))).toEqual(['audit:read']);
    expect(exceeding(new Set(['users:read']), new Set())).toEqual([]);
  });
});

describe('managing people', () => {
  it('refuses the own account, even for someone with every permission they hold', async () => {
    await expect(policyWith({}).assertCanManageUser(actor('users:update'), 'actor')).rejects.toThrow(
      /own account/,
    );
  });

  it('allows people with the same or less access', async () => {
    const policy = policyWith(held('/users/u1', ['users:read']));
    await expect(
      policy.assertCanManageUser(actor('users:read', 'users:update'), 'u1'),
    ).resolves.toBeUndefined();
  });

  it('refuses people with more access and names what is missing', async () => {
    const policy = policyWith(held('/users/u1', ['users:read', 'audit:read']));
    await expect(policy.assertCanManageUser(actor('users:read'), 'u1')).rejects.toThrow(/audit:read/);
    await expect(policy.canManageUser(actor('users:read'), 'u1')).resolves.toBe(false);
  });

  it("never touches holders of Keycloak's own administration roles", async () => {
    const policy = policyWith(held('/users/u1', [], ['manage-realm']));
    await expect(policy.assertCanManageUser(actor('users:read'), 'u1')).rejects.toThrow(
      /managed by the platform/,
    );
  });
});

describe('granting roles', () => {
  const outer: RoleRep = { id: 'outer', name: 'outer', composite: true };
  const inner: RoleRep = { id: 'inner', name: 'inner', composite: true };

  it('looks through nested roles', async () => {
    const policy = policyWith({
      '/roles-by-id/outer/composites': [inner],
      '/roles-by-id/inner/composites': [permission('roles:assign')],
    });
    await expect(policy.assertCanUseRole(actor('users:read'), outer)).rejects.toThrow(/roles:assign/);
    await expect(policy.assertCanUseRole(actor('roles:assign'), outer)).resolves.toBeUndefined();
  });

  it('survives roles that contain each other', async () => {
    const policy = policyWith({
      '/roles-by-id/outer/composites': [inner],
      '/roles-by-id/inner/composites': [outer],
    });
    await expect(policy.assertCanUseRole(actor(), outer)).resolves.toBeUndefined();
  });

  it("refuses roles that smuggle in Keycloak's administration roles", async () => {
    const policy = policyWith({ '/roles-by-id/outer/composites': [permission('manage-users', MANAGEMENT)] });
    await expect(policy.assertCanUseRole(actor(), outer)).rejects.toThrow(/managed by the platform/);
  });
});

describe('composing roles', () => {
  it('limits console permissions to those the author holds, and leaves other applications alone', () => {
    const policy = policyWith({});
    const check =
      (...permissions: RoleRep[]) =>
      () =>
        policy.assertCanUsePermissions(actor('users:read'), permissions, API);
    expect(check(permission('users:read'), permission('audit:read', 'client-other'))).not.toThrow();
    expect(check(permission('audit:read'))).toThrow(/audit:read/);
  });
});
