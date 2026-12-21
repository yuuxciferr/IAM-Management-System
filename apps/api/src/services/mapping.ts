import type { AppSummary, AppType, PermissionRef, RoleRef, RoleSummary, UserSummary } from '@iam/contracts';
import type { ClientRep, GroupRep, RoleRep, UserRep } from '../keycloak/types.ts';

const first = (user: UserRep, name: string) => user.attributes?.[name]?.[0] ?? '';

export function toUser(user: UserRep): UserSummary {
  return {
    id: user.id,
    username: user.username,
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? '',
    email: user.email ?? '',
    jobTitle: first(user, 'jobTitle'),
    department: first(user, 'department'),
    employeeId: first(user, 'employeeId'),
    enabled: user.enabled ?? false,
    source: user.federationLink
      ? 'directory'
      : user.username.startsWith('service-account-')
        ? 'service'
        : 'local',
    createdAt: user.createdTimestamp ?? null,
  };
}

export const toRole = (role: RoleRep): RoleRef => ({
  id: role.id,
  name: role.name,
  description: role.description ?? '',
});

export const toRoleSummary = (role: RoleRep): RoleSummary => ({
  ...toRole(role),
  builtIn: role.attributes?.builtIn?.[0] === 'true',
});

export const toPermission = (role: RoleRep, app: string): PermissionRef => ({ ...toRole(role), app });

export const groupDescription = (group: GroupRep) =>
  group.description ?? group.attributes?.description?.[0] ?? '';

/** Roles Keycloak needs internally. They are noise in an access review. */
export const isBusinessRole = (role: RoleRep) =>
  !role.name.startsWith('default-roles-') && !['offline_access', 'uma_authorization'].includes(role.name);

function appType(client: ClientRep): AppType {
  if (client.publicClient) return 'spa';
  if (client.standardFlowEnabled) return 'web';
  return client.serviceAccountsEnabled ? 'service' : 'api';
}

export function toApp(client: ClientRep): AppSummary {
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name || client.clientId,
    description: client.description ?? '',
    type: appType(client),
    enabled: client.enabled ?? false,
    builtIn: client.attributes?.['iam.builtIn'] === 'true',
  };
}

/** Clients that belong to Keycloak itself or to this platform's plumbing. */
const INTERNAL_CLIENTS = new Set([
  'account',
  'account-console',
  'admin-cli',
  'broker',
  'realm-management',
  'security-admin-console',
  'iam-service',
]);
export const isVisibleApp = (client: ClientRep) => !INTERNAL_CLIENTS.has(client.clientId);
