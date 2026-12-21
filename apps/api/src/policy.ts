import { CONSOLE_API_CLIENT, isPermission, type Permission } from '@iam/contracts';
import type { Actor } from './auth/plugin.ts';
import { forbidden } from './errors.ts';
import type { KeycloakClient } from './keycloak/client.ts';
import type { GroupRep, RoleRep } from './keycloak/types.ts';

/** What a user, group or role amounts to, as far as administering the platform is concerned. */
export interface Privileges {
  permissions: ReadonlySet<Permission>;
  /** Holds Keycloak's own administration roles, which this console never hands out or touches. */
  protected: boolean;
}

/** The permissions in `target` that `actor` does not hold. */
export function exceeding(actor: ReadonlySet<Permission>, target: ReadonlySet<Permission>): Permission[] {
  return [...target].filter((p) => !actor.has(p));
}

/**
 * Two rules stop delegated administrators from raising their own access:
 *  1. Nobody can hand out, or manage someone who holds, console permissions they lack themselves.
 *  2. Nobody can change their own access.
 */
export class AccessPolicy {
  readonly #kc: KeycloakClient;
  readonly #clientIds = new Map<string, string>();

  constructor(kc: KeycloakClient) {
    this.#kc = kc;
  }

  async assertCanManageUser(actor: Actor, userId: string): Promise<void> {
    if (actor.id === userId)
      throw forbidden('You cannot change your own account here. Use your account page.');
    this.#assertWithin(actor, await this.ofUser(userId), 'This person has more access than you');
  }

  async canManageUser(actor: Actor, userId: string): Promise<boolean> {
    if (actor.id === userId) return false;
    const target = await this.ofUser(userId);
    return !target.protected && exceeding(actor.permissions, target.permissions).length === 0;
  }

  async assertCanUseRole(actor: Actor, role: RoleRep): Promise<void> {
    this.#assertWithin(actor, await this.ofRole(role), 'This role gives more access than you have');
  }

  async assertCanUseGroup(actor: Actor, groupId: string): Promise<void> {
    this.#assertWithin(
      actor,
      await this.#effective(`/groups/${groupId}`),
      'This group gives more access than you have',
    );
  }

  assertCanUsePermissions(actor: Actor, permissions: RoleRep[], apiClientId: string): void {
    const wanted = permissions
      .filter((p) => p.containerId === apiClientId)
      .map((p) => p.name)
      .filter(isPermission);
    this.#assertWithin(
      actor,
      { permissions: new Set(wanted), protected: false },
      'You cannot give away permissions you do not have',
    );
  }

  /** Editing a role or group the actor benefits from would be a way around rule 2. */
  async assertNotOwnRole(actor: Actor, roleId: string): Promise<void> {
    const own = await this.#kc.get<RoleRep[]>(`/users/${actor.id}/role-mappings/realm/composite`);
    if (own.some((r) => r.id === roleId))
      throw forbidden('You hold this role, so someone else has to change it');
  }

  async assertNotOwnGroup(actor: Actor, group: GroupRep): Promise<void> {
    const own = await this.#kc.get<GroupRep[]>(`/users/${actor.id}/groups`, { max: 1000 });
    if (own.some((g) => g.path === group.path || g.path.startsWith(`${group.path}/`))) {
      throw forbidden('You belong to this group, so someone else has to change its roles');
    }
  }

  ofUser(userId: string): Promise<Privileges> {
    return this.#effective(`/users/${userId}`);
  }

  async ofRole(role: RoleRep): Promise<Privileges> {
    const [api, management] = await this.#clients();
    const permissions = new Set<Permission>();
    let isProtected = false;
    const seen = new Set<string>();
    const visit = async (current: RoleRep): Promise<void> => {
      if (seen.has(current.id)) return;
      seen.add(current.id);
      if (current.containerId === management) isProtected = true;
      if (current.containerId === api && isPermission(current.name)) permissions.add(current.name);
      if (!current.composite) return;
      const children = await this.#kc.get<RoleRep[]>(`/roles-by-id/${current.id}/composites`);
      await Promise.all(children.map(visit));
    };
    await visit(role);
    return { permissions, protected: isProtected };
  }

  apiClientId(): Promise<string> {
    return this.#clientId(CONSOLE_API_CLIENT);
  }

  /** Keycloak resolves composites, group membership and parent groups for us. */
  async #effective(base: string): Promise<Privileges> {
    const [api, management] = await this.#clients();
    const [held, administrative] = await Promise.all([
      this.#kc.get<RoleRep[]>(`${base}/role-mappings/clients/${api}/composite`),
      this.#kc.get<RoleRep[]>(`${base}/role-mappings/clients/${management}/composite`),
    ]);
    return {
      permissions: new Set(held.map((r) => r.name).filter(isPermission)),
      protected: administrative.length > 0,
    };
  }

  #assertWithin(actor: Actor, target: Privileges, message: string): void {
    if (target.protected) throw forbidden('This is managed by the platform and cannot be changed here');
    const missing = exceeding(actor.permissions, target.permissions);
    if (missing.length) throw forbidden(`${message}: ${missing.join(', ')}`);
  }

  #clients(): Promise<[string, string]> {
    return Promise.all([this.#clientId(CONSOLE_API_CLIENT), this.#clientId('realm-management')]);
  }

  async #clientId(clientId: string): Promise<string> {
    const cached = this.#clientIds.get(clientId);
    if (cached) return cached;
    const [client] = await this.#kc.get<{ id: string }[]>('/clients', { clientId });
    if (!client) throw new Error(`Client ${clientId} is missing. Run provisioning.`);
    this.#clientIds.set(clientId, client.id);
    return client.id;
  }
}
