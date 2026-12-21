import type { Permission } from './permissions.ts';

export interface Me {
  id: string;
  username: string;
  name: string;
  email: string;
  permissions: Permission[];
  organization: string;
  accountUrl: string;
}

export interface UserSummary {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  email: string;
  jobTitle: string;
  department: string;
  employeeId: string;
  enabled: boolean;
  source: 'directory' | 'local' | 'service';
  createdAt: number | null;
}

export interface RoleRef {
  id: string;
  name: string;
  description: string;
}

export interface EffectiveRole extends RoleRef {
  /** Where the grant comes from: assigned to the person, or inherited from these group paths. */
  direct: boolean;
  viaGroups: string[];
}

export interface PermissionRef {
  id: string;
  name: string;
  description: string;
  app: string;
}

export interface SessionInfo {
  id: string;
  ipAddress: string;
  startedAt: number;
  lastSeenAt: number;
  apps: string[];
}

export interface UserDetail extends UserSummary {
  groups: { id: string; name: string; path: string }[];
  roles: EffectiveRole[];
  permissions: PermissionRef[];
  sessions: SessionInfo[];
  mfa: { id: string; type: string; label: string; createdAt: number }[];
  pendingActions: string[];
  /** Too many failed sign-ins: temporarily blocked by brute-force protection. */
  lockedOut: boolean;
  /** Whether the current administrator may change this account at all. */
  manageable: boolean;
}

export interface GroupNode {
  id: string;
  name: string;
  path: string;
  description: string;
  children: GroupNode[];
}

export interface GroupDetail extends Omit<GroupNode, 'children'> {
  parentId: string | null;
  roles: RoleRef[];
  inheritedRoles: RoleRef[];
  members: UserSummary[];
}

export interface RoleSummary extends RoleRef {
  builtIn: boolean;
}

export interface RoleDetail extends RoleSummary {
  permissions: PermissionRef[];
  users: UserSummary[];
  groups: { id: string; name: string; path: string }[];
}

/** `api` only defines permissions and receives tokens: nobody signs in to it. */
export type AppType = 'web' | 'spa' | 'service' | 'api';

export interface AppSummary {
  id: string;
  clientId: string;
  name: string;
  description: string;
  type: AppType;
  enabled: boolean;
  builtIn: boolean;
}

export interface AppDetail extends AppSummary {
  redirectUris: string[];
  permissions: PermissionRef[];
  serviceAccountUserId: string | null;
  endpoints: { issuer: string; discovery: string };
}

export interface AuditEntry {
  id: number;
  at: string;
  actorId: string | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  targetName: string | null;
  outcome: 'success' | 'failure' | 'denied';
  detail: Record<string, unknown>;
  ip: string | null;
  requestId: string;
}

export interface ActivityEntry {
  id: number;
  at: string;
  kind: 'sign-in' | 'admin';
  type: string;
  username: string | null;
  userId: string | null;
  clientId: string | null;
  ip: string | null;
  error: string | null;
  detail: Record<string, unknown>;
}

export interface Page<T> {
  items: T[];
  /** Pass back as `before` to get the next page. */
  next: number | null;
}

export interface DirectoryStatus {
  reachable: boolean;
  latencyMs: number | null;
  error: string | null;
  url: string;
  baseDn: string;
  people: number;
  groups: number;
  changedSyncSeconds: number;
  fullSyncSeconds: number;
  drift: DriftItem[];
}

export interface DriftItem {
  kind:
    | 'user-missing-in-directory'
    | 'user-not-imported'
    | 'group-missing-in-directory'
    | 'group-not-imported'
    | 'lock-mismatch';
  name: string;
  detail: string;
}

export interface SyncResult {
  users: { added: number; updated: number; removed: number; failed: number };
  groups: { added: number; updated: number; failed: number };
}

export interface Dashboard {
  users: { total: number; disabled: number };
  groups: number;
  apps: number;
  activeSessions: { app: string; count: number }[];
  /** Last 24 hours, one bucket per hour, oldest first. */
  signIns: { hour: string; success: number; failed: number }[];
  /** Accounts or addresses with repeated failures in the last hour. */
  suspicious: { subject: string; kind: 'account' | 'address'; failures: number; lastAt: string }[];
  recentChanges: AuditEntry[] | null;
  directoryReachable: boolean;
}

export interface ApiError {
  error: string;
  message: string;
  fields?: Record<string, string>;
  requestId?: string;
}
