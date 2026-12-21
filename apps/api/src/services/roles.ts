import type { CreateRoleInput, PermissionRef, RoleDetail, RoleSummary } from '@iam/contracts';
import type { Actor } from '../auth/plugin.ts';
import { forbidden, HttpError, notFound } from '../errors.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { GroupRep, RoleRep, UserRep } from '../keycloak/types.ts';
import type { AccessPolicy } from '../policy.ts';
import type { AppService } from './apps.ts';
import { isBusinessRole, toPermission, toRoleSummary, toUser } from './mapping.ts';

export class RoleService {
  readonly #kc: KeycloakClient;
  readonly #policy: AccessPolicy;
  readonly #apps: AppService;

  constructor(kc: KeycloakClient, policy: AccessPolicy, apps: AppService) {
    this.#kc = kc;
    this.#policy = policy;
    this.#apps = apps;
  }

  async list(): Promise<RoleSummary[]> {
    const roles = await this.#kc.get<RoleRep[]>('/roles', { briefRepresentation: false, max: 1000 });
    return roles
      .filter(isBusinessRole)
      .map(toRoleSummary)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Resolves a business role. Permissions and Keycloak's internal roles are not addressable here. */
  async find(id: string): Promise<RoleRep> {
    const role = await this.#kc.get<RoleRep>(`/roles-by-id/${id}`);
    if (role.clientRole || !isBusinessRole(role)) throw notFound('The role');
    return role;
  }

  async detail(id: string): Promise<RoleDetail> {
    const role = await this.find(id);
    const name = encodeURIComponent(role.name);
    const [permissions, users, groups] = await Promise.all([
      this.#permissions(role),
      this.#kc.get<UserRep[]>(`/roles/${name}/users`, { max: 500 }),
      this.#kc.get<GroupRep[]>(`/roles/${name}/groups`, { max: 500 }),
    ]);
    return {
      ...toRoleSummary(role),
      permissions,
      users: users.map(toUser),
      groups: groups.map(({ id: groupId, name: groupName, path }) => ({
        id: groupId,
        name: groupName,
        path,
      })),
    };
  }

  async create(input: CreateRoleInput): Promise<{ id: string }> {
    await this.#kc.post('/roles', input);
    const role = await this.#kc.get<RoleRep>(`/roles/${encodeURIComponent(input.name)}`);
    return { id: role.id };
  }

  async describe(role: RoleRep, description: string): Promise<void> {
    assertEditable(role);
    await this.#kc.put(`/roles-by-id/${role.id}`, { ...role, description });
  }

  async remove(actor: Actor, role: RoleRep): Promise<void> {
    assertEditable(role);
    await this.#policy.assertCanUseRole(actor, role);
    await this.#kc.delete(`/roles-by-id/${role.id}`);
  }

  /** Replaces the permission set and reports the difference for the audit trail. */
  async setPermissions(actor: Actor, role: RoleRep, permissionIds: string[]) {
    assertEditable(role);
    await this.#policy.assertNotOwnRole(actor, role.id);
    await this.#policy.assertCanUseRole(actor, role);

    const catalogue = await this.#apps.permissionRoles();
    const wanted = permissionIds.map((id) => {
      const permission = catalogue.get(id)?.role;
      if (!permission)
        throw new HttpError(400, 'unknown_permission', 'A selected permission no longer exists');
      return permission;
    });
    this.#policy.assertCanUsePermissions(actor, wanted, await this.#policy.apiClientId());

    const path = `/roles-by-id/${role.id}/composites`;
    const current = (await this.#kc.get<RoleRep[]>(path)).filter((r) => r.clientRole);
    const added = wanted.filter((w) => !current.some((c) => c.id === w.id));
    const removed = current.filter((c) => !wanted.some((w) => w.id === c.id));
    if (added.length) await this.#kc.post(path, added);
    if (removed.length) await this.#kc.delete(path, removed);
    return { added: added.map((r) => r.name), removed: removed.map((r) => r.name) };
  }

  async #permissions(role: RoleRep): Promise<PermissionRef[]> {
    if (!role.composite) return [];
    const [composites, apps] = await Promise.all([
      this.#kc.get<RoleRep[]>(`/roles-by-id/${role.id}/composites`),
      this.#apps.visible(),
    ]);
    const names = new Map(apps.map((a) => [a.id, a.clientId]));
    return composites
      .filter((r) => r.clientRole)
      .map((r) => toPermission(r, names.get(r.containerId ?? '') ?? 'keycloak'));
  }
}

function assertEditable(role: RoleRep): void {
  if (role.attributes?.builtIn?.[0] === 'true') throw forbidden('Built-in roles cannot be changed');
}
