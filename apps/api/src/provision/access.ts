import { ALL_PERMISSIONS, BUILT_IN_ROLES, CONSOLE_API_CLIENT, PERMISSIONS } from '@iam/contracts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { ClientRep, GroupRep, RoleRep } from '../keycloak/types.ts';

export async function clientByName(kc: KeycloakClient, clientId: string): Promise<ClientRep | undefined> {
  return (await kc.get<ClientRep[]>('/clients', { clientId }))[0];
}

export async function ensureClient(
  kc: KeycloakClient,
  representation: Partial<ClientRep> & { clientId: string } & Record<string, unknown>,
): Promise<string> {
  const existing = await clientByName(kc, representation.clientId);
  if (!existing) return kc.create('/clients', representation);
  await kc.put(`/clients/${existing.id}`, {
    ...existing,
    ...representation,
    attributes: { ...existing.attributes, ...(representation.attributes ?? {}) },
  });
  return existing.id;
}

/** Creates or updates client roles, which is how permissions are represented. */
export async function ensurePermissions(
  kc: KeycloakClient,
  clientUuid: string,
  permissions: Record<string, string>,
): Promise<Map<string, RoleRep>> {
  const path = `/clients/${clientUuid}/roles`;
  const existing = new Map((await kc.get<RoleRep[]>(path)).map((r) => [r.name, r]));
  for (const [name, description] of Object.entries(permissions)) {
    const role = existing.get(name);
    if (!role) await kc.post(path, { name, description });
    else if (role.description !== description)
      await kc.put(`/roles-by-id/${role.id}`, { ...role, description });
  }
  return new Map((await kc.get<RoleRep[]>(path)).map((r) => [r.name, r]));
}

export async function ensureRole(
  kc: KeycloakClient,
  name: string,
  description: string,
  permissions: RoleRep[],
  attributes: Record<string, string[]> = {},
): Promise<RoleRep> {
  const path = `/roles/${encodeURIComponent(name)}`;
  if (!(await kc.find(path))) await kc.post('/roles', { name, description });
  const role = await kc.get<RoleRep>(path);
  await kc.put(path, { ...role, description, attributes: { ...role.attributes, ...attributes } });

  const current = await kc.get<RoleRep[]>(`/roles-by-id/${role.id}/composites`);
  const wanted = new Set(permissions.map((p) => p.id));
  const missing = permissions.filter((p) => !current.some((c) => c.id === p.id));
  const surplus = current.filter((c) => !wanted.has(c.id));
  if (missing.length) await kc.post(`/roles-by-id/${role.id}/composites`, missing);
  if (surplus.length) await kc.delete(`/roles-by-id/${role.id}/composites`, surplus);
  return role;
}

export async function ensureConsoleAccess(
  kc: KeycloakClient,
): Promise<{ apiUuid: string; permissions: RoleRep[] }> {
  const apiUuid = await ensureClient(kc, {
    clientId: CONSOLE_API_CLIENT,
    name: 'Administration API',
    description: 'Resource server that defines the console permissions',
    // Never signs anyone in. It only exists to own permissions and to be a token audience.
    publicClient: false,
    standardFlowEnabled: false,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false,
    fullScopeAllowed: false,
    attributes: { 'iam.builtIn': 'true' },
  });
  const permissions = await ensurePermissions(kc, apiUuid, PERMISSIONS);
  const pick = (names: readonly string[]) =>
    names.map((name) => {
      const role = permissions.get(name);
      if (!role) throw new Error(`Permission ${name} was not created`);
      return role;
    });
  for (const [name, role] of Object.entries(BUILT_IN_ROLES)) {
    await ensureRole(kc, name, role.description, pick(role.permissions), { builtIn: ['true'] });
  }
  return { apiUuid, permissions: pick(ALL_PERMISSIONS) };
}

export async function allGroups(kc: KeycloakClient): Promise<GroupRep[]> {
  const result: GroupRep[] = [];
  const visit = async (groups: GroupRep[]) => {
    for (const group of groups) {
      result.push(group);
      if (group.subGroupCount) {
        await visit(
          await kc.get<GroupRep[]>(`/groups/${group.id}/children`, { max: 1000, briefRepresentation: false }),
        );
      }
    }
  };
  await visit(await kc.get<GroupRep[]>('/groups', { max: 1000, briefRepresentation: false }));
  return result;
}
