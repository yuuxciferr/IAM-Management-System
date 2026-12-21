/**
 * Permission catalogue of the console itself.
 *
 * Permissions are client roles of the `iam-api` client in Keycloak and business roles are realm
 * composite roles that bundle them, so Keycloak stays the only source of truth and every token
 * already carries the caller's effective permissions.
 */
export const CONSOLE_API_CLIENT = 'iam-api';

export const PERMISSIONS = {
  'users:read': 'View people, their groups and effective access',
  'users:create': 'Create accounts',
  'users:update': 'Edit profiles, enable and disable accounts',
  'users:delete': 'Delete accounts',
  'users:credentials': 'Reset passwords and second factors',
  'sessions:revoke': 'Sign people out of all applications',
  'groups:read': 'View groups and their members',
  'groups:manage': 'Create, describe and delete groups',
  'groups:members': 'Add and remove group members',
  'roles:read': 'View roles and permissions',
  'roles:manage': 'Create roles and choose their permissions',
  'roles:assign': 'Grant roles to people and groups',
  'apps:read': 'View registered applications',
  'apps:manage': 'Register applications, rotate secrets, define their permissions',
  'directory:read': 'View directory health and drift',
  'directory:sync': 'Start a directory synchronisation',
  'audit:read': 'View and verify the audit trail and sign-in activity',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export function isPermission(value: string): value is Permission {
  return Object.hasOwn(PERMISSIONS, value);
}

export interface BuiltInRole {
  description: string;
  permissions: readonly Permission[];
}

const READ_ONLY = ALL_PERMISSIONS.filter((p) => p.endsWith(':read'));

/** Roles created by provisioning. The console refuses to edit or delete them. */
export const BUILT_IN_ROLES: Record<string, BuiltInRole> = {
  'iam-super-admin': {
    description: 'Full control of the identity platform',
    permissions: ALL_PERMISSIONS,
  },
  'iam-user-admin': {
    description: 'Runs the joiner, mover and leaver process',
    permissions: [
      'users:read',
      'users:create',
      'users:update',
      'users:delete',
      'users:credentials',
      'sessions:revoke',
      'groups:read',
      'groups:members',
      'roles:read',
      'directory:read',
      'directory:sync',
    ],
  },
  'iam-access-admin': {
    description: 'Designs roles and groups and connects applications',
    permissions: [
      'users:read',
      'groups:read',
      'groups:manage',
      'groups:members',
      'roles:read',
      'roles:manage',
      'roles:assign',
      'apps:read',
      'apps:manage',
    ],
  },
  'iam-helpdesk': {
    description: 'Unlocks people: password resets, second factors, sign-outs',
    permissions: ['users:read', 'users:credentials', 'sessions:revoke', 'groups:read'],
  },
  'iam-auditor': {
    description: 'Reads everything, changes nothing',
    permissions: READ_ONLY,
  },
};
