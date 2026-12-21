import { randomInt } from 'node:crypto';
import type { CreateUserInput, UpdateUserInput, UserDetail, UserSummary } from '@iam/contracts';
import type { Actor } from '../auth/plugin.ts';
import type { Directory } from '../directory.ts';
import { forbidden, HttpError } from '../errors.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { ClientRep, GroupRep, RoleRep, SessionRep, UserRep } from '../keycloak/types.ts';
import type { AccessPolicy } from '../policy.ts';
import { allGroups } from '../provision/access.ts';
import type { AppService } from './apps.ts';
import type { GroupService } from './groups.ts';
import { isBusinessRole, toPermission, toRole, toUser } from './mapping.ts';

const BREAK_GLASS = 'platform-admin';
const PROFILE_ATTRIBUTES = ['jobTitle', 'department', 'employeeId'] as const;

export class UserService {
  readonly #kc: KeycloakClient;
  readonly #directory: Directory;
  readonly #policy: AccessPolicy;
  readonly #groups: GroupService;
  readonly #apps: AppService;

  constructor(
    kc: KeycloakClient,
    directory: Directory,
    policy: AccessPolicy,
    groups: GroupService,
    apps: AppService,
  ) {
    this.#kc = kc;
    this.#directory = directory;
    this.#policy = policy;
    this.#groups = groups;
    this.#apps = apps;
  }

  async list(query: { search?: string; enabled?: 'true' | 'false'; page: number; pageSize: number }) {
    const { search, enabled } = query;
    const [users, all, disabled] = await Promise.all([
      this.#kc.get<UserRep[]>('/users', {
        search,
        enabled,
        first: (query.page - 1) * query.pageSize,
        max: query.pageSize,
        briefRepresentation: false,
      }),
      this.#kc.get<number>('/users/count', { search }),
      this.#kc.get<number>('/users/count', { search, enabled: false }),
    ]);
    // Keycloak's count for enabled=true includes service accounts, so it is derived instead.
    const total = enabled === undefined ? all : enabled === 'false' ? disabled : all - disabled;
    return { items: users.map(toUser) satisfies UserSummary[], total };
  }

  find(id: string): Promise<UserRep> {
    return this.#kc.get<UserRep>(`/users/${id}`);
  }

  async detail(actor: Actor, id: string): Promise<UserDetail> {
    const user = await this.find(id);
    const [direct, effective, memberships, groups, permissions, sessions, credentials, attack, manageable] =
      await Promise.all([
        this.#kc.get<RoleRep[]>(`/users/${id}/role-mappings/realm`),
        this.#kc.get<RoleRep[]>(`/users/${id}/role-mappings/realm/composite`),
        this.#kc.get<GroupRep[]>(`/users/${id}/groups`, { max: 1000 }),
        allGroups(this.#kc),
        this.#permissions(id),
        this.#kc.get<SessionRep[]>(`/users/${id}/sessions`),
        this.#kc.get<{ id: string; type: string; userLabel?: string; createdDate?: number }[]>(
          `/users/${id}/credentials`,
        ),
        this.#kc.get<{ disabled?: boolean }>(`/attack-detection/brute-force/users/${id}`),
        this.#policy.canManageUser(actor, id),
      ]);

    const grants = new Map<string, string[]>();
    for (const group of groups as (GroupRep & { realmRoles?: string[] })[]) {
      const applies = memberships.some((m) => m.path === group.path || m.path.startsWith(`${group.path}/`));
      if (!applies) continue;
      for (const role of group.realmRoles ?? []) grants.set(role, [...(grants.get(role) ?? []), group.path]);
    }
    const assigned = new Set(direct.map((r) => r.id));
    return {
      ...toUser(user),
      groups: memberships.map(({ id: groupId, name, path }) => ({ id: groupId, name, path })),
      roles: effective.filter(isBusinessRole).map((role) => ({
        ...toRole(role),
        direct: assigned.has(role.id),
        viaGroups: grants.get(role.name) ?? [],
      })),
      permissions,
      sessions: sessions.map((s) => ({
        id: s.id,
        ipAddress: s.ipAddress ?? '',
        startedAt: s.start ?? 0,
        lastSeenAt: s.lastAccess ?? 0,
        apps: Object.values(s.clients ?? {}),
      })),
      mfa: credentials
        .filter((c) => c.type !== 'password' && c.type !== 'password-history')
        .map((c) => ({ id: c.id, type: c.type, label: c.userLabel ?? '', createdAt: c.createdDate ?? 0 })),
      pendingActions: user.requiredActions ?? [],
      lockedOut: attack.disabled ?? false,
      manageable,
    };
  }

  /** New accounts are written to the directory by Keycloak. Returns a password to hand over once. */
  async create(actor: Actor, input: CreateUserInput): Promise<{ id: string; temporaryPassword: string }> {
    const groupIds = input.groupIds ?? [];
    if (groupIds.length && !actor.permissions.has('groups:members')) {
      throw forbidden('Adding people to groups needs the permission groups:members');
    }
    for (const groupId of groupIds) await this.#policy.assertCanUseGroup(actor, groupId);

    const id = await this.#kc.create('/users', {
      username: input.username,
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      emailVerified: true,
      enabled: true,
      attributes: Object.fromEntries(PROFILE_ATTRIBUTES.map((name) => [name, toValues(input[name])])),
    });
    try {
      const temporaryPassword = await this.#setTemporaryPassword(id);
      for (const groupId of groupIds) await this.#kc.put(`/users/${id}/groups/${groupId}`);
      return { id, temporaryPassword };
    } catch (error) {
      // Leave nothing half-created behind: the administrator can simply try again.
      await this.#kc.delete(`/users/${id}`).catch(() => {});
      throw error;
    }
  }

  async update(actor: Actor, user: UserRep, input: UpdateUserInput): Promise<void> {
    await this.#policy.assertCanManageUser(actor, user.id);
    if (input.enabled === false && user.username === BREAK_GLASS) {
      throw forbidden('The break-glass administrator cannot be disabled');
    }
    const { enabled, jobTitle, department, employeeId, ...profile } = input;
    const attributes = { ...user.attributes };
    for (const [name, value] of Object.entries({ jobTitle, department, employeeId })) {
      if (value !== undefined) attributes[name] = toValues(value);
    }

    const directoryDn = user.federationLink ? user.attributes?.LDAP_ENTRY_DN?.[0] : undefined;
    const changesState = enabled !== undefined && enabled !== user.enabled;
    // Single sign-on is always the more restrictive side while the two systems are updated:
    // it closes first when disabling and opens last when enabling.
    if (changesState && enabled && directoryDn) await this.#directory.setLocked(directoryDn, false);
    await this.#kc.put(`/users/${user.id}`, {
      ...user,
      ...profile,
      attributes,
      enabled: enabled ?? user.enabled,
    });
    if (changesState && !enabled) {
      await this.#kc.post(`/users/${user.id}/logout`);
      if (directoryDn) await this.#directory.setLocked(directoryDn, true);
    }
  }

  async remove(actor: Actor, user: UserRep): Promise<void> {
    await this.#policy.assertCanManageUser(actor, user.id);
    if (user.username === BREAK_GLASS) throw forbidden('The break-glass administrator cannot be deleted');
    if (user.username.startsWith('service-account-')) {
      throw forbidden('Delete the application this service account belongs to instead');
    }
    await this.#kc.post(`/users/${user.id}/logout`);
    await this.#kc.delete(`/users/${user.id}`);
  }

  async resetPassword(actor: Actor, id: string, method: 'temporary' | 'email') {
    await this.#policy.assertCanManageUser(actor, id);
    if (method === 'email') {
      try {
        await this.#kc.put(`/users/${id}/execute-actions-email`, ['UPDATE_PASSWORD'], { lifespan: 3600 });
      } catch (error) {
        throw Object.assign(
          new HttpError(502, 'mail_failed', 'The email could not be sent. Check the mail settings.'),
          {
            cause: error,
          },
        );
      }
      return {};
    }
    const temporaryPassword = await this.#setTemporaryPassword(id);
    // Whoever triggered the reset may not be the only one with the old password.
    await this.#kc.post(`/users/${id}/logout`);
    await this.#kc.delete(`/attack-detection/brute-force/users/${id}`);
    return { temporaryPassword };
  }

  async removeMfa(actor: Actor, id: string): Promise<void> {
    await this.#policy.assertCanManageUser(actor, id);
    const credentials = await this.#kc.get<{ id: string; type: string }[]>(`/users/${id}/credentials`);
    for (const credential of credentials.filter(
      (c) => c.type !== 'password' && c.type !== 'password-history',
    )) {
      await this.#kc.delete(`/users/${id}/credentials/${credential.id}`);
    }
    await this.#kc.post(`/users/${id}/logout`);
  }

  async unlock(actor: Actor, id: string): Promise<void> {
    await this.#policy.assertCanManageUser(actor, id);
    await this.#kc.delete(`/attack-detection/brute-force/users/${id}`);
  }

  async signOut(actor: Actor, id: string): Promise<void> {
    await this.#policy.assertCanManageUser(actor, id);
    await this.#kc.post(`/users/${id}/logout`);
  }

  async setRole(actor: Actor, user: UserRep, role: RoleRep, granted: boolean): Promise<void> {
    await this.#policy.assertCanManageUser(actor, user.id);
    await this.#policy.assertCanUseRole(actor, role);
    const path = `/users/${user.id}/role-mappings/realm`;
    const client = await this.#serviceClient(user);
    if (granted) {
      // A service client only receives roles that are also in its token scope.
      if (client) await this.#kc.post(`/clients/${client.id}/scope-mappings/realm`, [role]);
      await this.#kc.post(path, [role]);
    } else {
      await this.#kc.delete(path, [role]);
      if (client) await this.#kc.delete(`/clients/${client.id}/scope-mappings/realm`, [role]);
    }
  }

  setGroup(actor: Actor, userId: string, groupId: string, member: boolean): Promise<void> {
    return this.#groups.setMember(actor, groupId, userId, member);
  }

  async #serviceClient(user: UserRep): Promise<ClientRep | undefined> {
    const prefix = 'service-account-';
    if (!user.username.startsWith(prefix)) return undefined;
    return (await this.#kc.get<ClientRep[]>('/clients', { clientId: user.username.slice(prefix.length) }))[0];
  }

  async #permissions(userId: string) {
    const apps = await this.#apps.visible();
    const perApp = await Promise.all(
      apps.map(async (app) => {
        const roles = await this.#kc.get<RoleRep[]>(
          `/users/${userId}/role-mappings/clients/${app.id}/composite`,
        );
        return roles.map((role) => toPermission(role, app.clientId));
      }),
    );
    return perApp.flat();
  }

  async #setTemporaryPassword(id: string): Promise<string> {
    const value = temporaryPassword();
    await this.#kc.put(`/users/${id}/reset-password`, { type: 'password', value, temporary: true });
    return value;
  }
}

const toValues = (value: string | undefined) => (value ? [value] : []);

/** About 95 bits, grouped and without look-alike characters because people read these out loud. */
export function temporaryPassword(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679';
  const pick = () => alphabet[randomInt(alphabet.length)];
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, pick).join('')).join('-');
}
