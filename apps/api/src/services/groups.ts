import type { CreateGroupInput, GroupDetail, GroupNode } from '@iam/contracts';
import type { Actor } from '../auth/plugin.ts';
import { LDAP_GROUP_MAPPER } from '../config.ts';
import type { Directory } from '../directory.ts';
import { conflict, notFound, upstream } from '../errors.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { ComponentRep, GroupRep, RoleRep, SyncRep, UserRep } from '../keycloak/types.ts';
import type { AccessPolicy } from '../policy.ts';
import { allGroups } from '../provision/access.ts';
import { findLdapProvider } from '../provision/ldap.ts';
import { groupDescription, isBusinessRole, toRole, toUser } from './mapping.ts';

/**
 * The directory owns the group structure. Changes are written there first and then pulled into
 * Keycloak, which adds the one thing the directory does not know: which roles a group grants.
 */
export class GroupService {
  readonly #kc: KeycloakClient;
  readonly #directory: Directory;
  readonly #policy: AccessPolicy;

  constructor(kc: KeycloakClient, directory: Directory, policy: AccessPolicy) {
    this.#kc = kc;
    this.#directory = directory;
    this.#policy = policy;
  }

  async tree(): Promise<GroupNode[]> {
    const roots: GroupNode[] = [];
    const byPath = new Map<string, GroupNode>();
    // Parents come before their children, so each parent is already known.
    for (const group of await allGroups(this.#kc)) {
      const node = {
        id: group.id,
        name: group.name,
        path: group.path,
        description: groupDescription(group),
        children: [],
      };
      byPath.set(group.path, node);
      const parent = byPath.get(group.path.slice(0, group.path.lastIndexOf('/')));
      (parent?.children ?? roots).push(node);
    }
    return roots;
  }

  find(id: string): Promise<GroupRep> {
    return this.#kc.get<GroupRep>(`/groups/${id}`);
  }

  async detail(id: string): Promise<GroupDetail> {
    const group = await this.find(id);
    const [direct, members, ancestors] = await Promise.all([
      this.#kc.get<RoleRep[]>(`/groups/${id}/role-mappings/realm`),
      this.#kc.get<UserRep[]>(`/groups/${id}/members`, { max: 500, briefRepresentation: false }),
      this.#ancestors(group),
    ]);
    const inherited = await Promise.all(
      ancestors.map((a) => this.#kc.get<RoleRep[]>(`/groups/${a.id}/role-mappings/realm`)),
    );
    const own = new Set(direct.map((r) => r.id));
    const inheritedRoles = new Map(
      inherited
        .flat()
        .filter((r) => !own.has(r.id))
        .map((r) => [r.id, toRole(r)]),
    );
    return {
      id: group.id,
      name: group.name,
      path: group.path,
      description: groupDescription(group),
      parentId: ancestors.at(-1)?.id ?? null,
      roles: direct.filter(isBusinessRole).map(toRole),
      inheritedRoles: [...inheritedRoles.values()],
      members: members.map(toUser).sort((a, b) => a.username.localeCompare(b.username)),
    };
  }

  async create(input: CreateGroupInput): Promise<{ id: string }> {
    const parent = input.parentId ? await this.find(input.parentId) : null;
    await this.#directory.createGroup(input.name, input.description ?? '', parent?.name ?? null);
    await this.sync();
    const group = await this.#byPath(`${parent?.path ?? ''}/${input.name}`);
    if (!group) throw upstream('The group is in the directory but has not reached the identity provider yet');
    return { id: group.id };
  }

  async describe(group: GroupRep, description: string): Promise<void> {
    await this.#directory.describeGroup(group.name, description);
    await this.sync();
  }

  async remove(actor: Actor, group: GroupRep): Promise<void> {
    if (group.subGroupCount) throw conflict('Delete or move its subgroups first');
    await this.#policy.assertCanUseGroup(actor, group.id);
    await this.#directory.deleteGroup(group.name);
    await this.#kc.delete(`/groups/${group.id}`);
  }

  async setMember(actor: Actor, groupId: string, userId: string, member: boolean): Promise<void> {
    await this.#policy.assertCanManageUser(actor, userId);
    await this.#policy.assertCanUseGroup(actor, groupId);
    const path = `/users/${userId}/groups/${groupId}`;
    if (member) await this.#kc.put(path);
    else await this.#kc.delete(path);
  }

  async setRole(actor: Actor, group: GroupRep, role: RoleRep, granted: boolean): Promise<void> {
    await this.#policy.assertNotOwnGroup(actor, group);
    await this.#policy.assertCanUseGroup(actor, group.id);
    await this.#policy.assertCanUseRole(actor, role);
    const path = `/groups/${group.id}/role-mappings/realm`;
    if (granted) await this.#kc.post(path, [role]);
    else await this.#kc.delete(path, [role]);
  }

  async sync(): Promise<SyncRep> {
    const provider = await findLdapProvider(this.#kc);
    if (!provider) throw notFound('The directory connection');
    const mappers = await this.#kc.get<ComponentRep[]>('/components', { parent: provider.id });
    const mapper = mappers.find((m) => m.name === LDAP_GROUP_MAPPER);
    return this.#kc.post<SyncRep>(`/user-storage/${provider.id}/mappers/${mapper?.id}/sync`, undefined, {
      direction: 'fedToKeycloak',
    });
  }

  async #ancestors(group: GroupRep): Promise<GroupRep[]> {
    const parts = group.path.split('/').slice(1, -1);
    const paths = parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}`);
    const found = await Promise.all(paths.map((p) => this.#byPath(p)));
    return found.filter((g): g is GroupRep => g !== undefined);
  }

  #byPath(path: string): Promise<GroupRep | undefined> {
    return this.#kc.find<GroupRep>(
      `/group-by-path/${path.slice(1).split('/').map(encodeURIComponent).join('/')}`,
    );
  }
}
