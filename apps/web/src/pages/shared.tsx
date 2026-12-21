import type { AuditEntry, EffectiveRole, PermissionRef, UserSummary } from '@iam/contracts';
import { Link } from 'react-router';
import { Badge, Empty, Table, Time } from '../ui/index.tsx';

export const fullName = (user: Pick<UserSummary, 'firstName' | 'lastName' | 'username'>) =>
  `${user.firstName} ${user.lastName}`.trim() || user.username;

export function UserStatus({ user }: { user: Pick<UserSummary, 'enabled' | 'source'> }) {
  return (
    <span className="flex flex-wrap gap-1">
      {user.enabled ? <Badge tone="accent">Active</Badge> : <Badge tone="danger">Disabled</Badge>}
      {user.source === 'local' && <Badge>Local account</Badge>}
      {user.source === 'service' && <Badge>Service account</Badge>}
    </span>
  );
}

export function PermissionList({ permissions }: { permissions: PermissionRef[] }) {
  if (permissions.length === 0) return <Empty>No permissions.</Empty>;
  const apps = Map.groupBy(permissions, (p) => p.app);
  return (
    <div className="divide-y divide-line">
      {[...apps].map(([app, items]) => (
        <div key={app} className="px-4 py-3">
          <h3 className="mb-1.5 text-sm text-soft">{app}</h3>
          <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {items.map((p) => (
              <li key={p.id}>
                <span className="font-medium">{p.name}</span>
                {p.description && <span className="block text-soft">{p.description}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export const roleOrigin = (role: EffectiveRole) =>
  [role.direct && 'Assigned directly', ...role.viaGroups.map((path) => `From ${path}`)]
    .filter(Boolean)
    .join(', ') || 'Included in another role';

const VERBS: Record<string, string> = {
  'user.create': 'Created account',
  'user.update': 'Edited profile',
  'user.enable': 'Enabled account',
  'user.disable': 'Disabled account',
  'user.delete': 'Deleted account',
  'user.password-reset': 'Reset password',
  'user.mfa-reset': 'Removed second factor',
  'user.unlock': 'Unlocked account',
  'user.sign-out': 'Signed out everywhere',
  'user.role-grant': 'Granted role',
  'user.role-revoke': 'Revoked role',
  'group.create': 'Created group',
  'group.update': 'Edited group',
  'group.delete': 'Deleted group',
  'group.member-add': 'Added to group',
  'group.member-remove': 'Removed from group',
  'group.role-grant': 'Granted role to group',
  'group.role-revoke': 'Revoked role from group',
  'role.create': 'Created role',
  'role.update': 'Edited role',
  'role.permissions': 'Changed permissions',
  'role.delete': 'Deleted role',
  'app.create': 'Registered application',
  'app.update': 'Edited application',
  'app.delete': 'Deleted application',
  'app.rotate-secret': 'Rotated client secret',
  'app.permission-add': 'Added permission',
  'app.permission-remove': 'Removed permission',
  'directory.sync': 'Synchronised directory',
  'access.denied': 'Tried to use',
};

const LINKS: Record<string, string> = { user: '/users', group: '/groups', role: '/roles', app: '/apps' };

function Target({ entry }: { entry: AuditEntry }) {
  const name = entry.targetName ?? entry.targetId ?? '';
  const base = LINKS[entry.targetType];
  if (!base || !entry.targetId || entry.action.endsWith('.delete')) return name;
  return (
    <Link to={`${base}/${entry.targetId}`} className="font-medium text-accent hover:underline">
      {name}
    </Link>
  );
}

function detailText({ action, detail }: AuditEntry): string {
  const { role, group, permission, reason, added, removed, fields } = detail as Record<
    string,
    string & string[]
  >;
  const parts = [role, group, permission];
  if (action === 'role.permissions') {
    if (added?.length) parts.push(`added ${added.join(', ')}` as string & string[]);
    if (removed?.length) parts.push(`removed ${removed.join(', ')}` as string & string[]);
  }
  if (action === 'user.update' && fields) parts.push(fields.join(', ') as string & string[]);
  if (reason) parts.push(reason);
  return parts.filter(Boolean).join('. ');
}

export function AuditTable({ entries, compact }: { entries: AuditEntry[]; compact?: boolean }) {
  return (
    <Table head={['When', 'Who', 'What', 'On', ...(compact ? [] : ['Detail', 'Address'])]}>
      {entries.map((entry) => (
        <tr key={entry.id}>
          <td className="text-soft">
            <Time value={entry.at} />
          </td>
          <td className="whitespace-nowrap">{entry.actorName}</td>
          <td>
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              {VERBS[entry.action] ?? entry.action}
              {entry.outcome === 'denied' && <Badge tone="danger">Denied</Badge>}
              {entry.outcome === 'failure' && <Badge tone="warn">Failed</Badge>}
            </span>
          </td>
          <td className="break-words">
            <Target entry={entry} />
          </td>
          {!compact && (
            <>
              <td className="max-w-80 text-soft">{detailText(entry)}</td>
              <td className="text-soft tabular-nums">{entry.ip}</td>
            </>
          )}
        </tr>
      ))}
    </Table>
  );
}
