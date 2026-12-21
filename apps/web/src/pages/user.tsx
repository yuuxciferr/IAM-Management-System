import type { GroupNode, RoleSummary, UpdateUserInput, UserDetail } from '@iam/contracts';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useApi, useCan, useChange, useMe } from '../api.ts';
import {
  Badge,
  Button,
  Confirm,
  Dialog,
  Empty,
  Field,
  Form,
  Loaded,
  OneTimeSecret,
  PageHeader,
  Panel,
  Select,
  Time,
} from '../ui/index.tsx';
import { fullName, PermissionList, roleOrigin, UserStatus } from './shared.tsx';
import { flatten } from './users.tsx';

export function UserPage() {
  const { id = '' } = useParams();
  const user = useApi<UserDetail>(`/users/${id}`);
  return <Loaded of={user}>{(data) => <Profile user={data} />}</Loaded>;
}

const AFFECTS = ['users', 'groups', 'roles', 'directory'];

function Profile({ user }: { user: UserDetail }) {
  const me = useMe();
  const can = useCan();
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'disable' | null>(null);
  const update = useChange<UpdateUserInput>({
    request: (input) => [`/users/${user.id}`, 'PATCH', input],
    affects: AFFECTS,
    done: 'Saved',
  });
  const close = () => setDialog(null);
  const editable = user.manageable && user.source !== 'service';

  return (
    <>
      <PageHeader
        back={{ to: '/users', label: 'People' }}
        title={fullName(user)}
        intro={[user.jobTitle, user.department].filter(Boolean).join(', ')}
        actions={
          editable &&
          can('users:update') && (
            <>
              <Button onClick={() => setDialog('edit')}>Edit</Button>
              {user.enabled ? (
                <Button onClick={() => setDialog('disable')}>Disable</Button>
              ) : (
                <Button onClick={() => update.mutate({ enabled: true })} disabled={update.isPending}>
                  Enable
                </Button>
              )}
              {can('users:delete') && (
                <Button tone="danger" onClick={() => setDialog('delete')}>
                  Delete
                </Button>
              )}
            </>
          )
        }
      />
      {!user.manageable && (
        <p className="mb-5 rounded-lg border border-line bg-sunken px-4 py-3 text-sm text-soft">
          {user.id === me.id ? (
            <>
              This is you. Change your password and second factor on{' '}
              <a href={me.accountUrl} className="text-accent underline">
                your account page
              </a>
              . Someone else has to change your access.
            </>
          ) : (
            'This person has more access than you, so you can look but not make changes.'
          )}
        </p>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="Profile">
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-y-2 px-4 py-3 text-sm [&_dt]:text-soft">
            <dt>Status</dt>
            <dd>
              <UserStatus user={user} />
            </dd>
            <dt>Username</dt>
            <dd>{user.username}</dd>
            <dt>Email</dt>
            <dd className="break-words">{user.email || 'None'}</dd>
            <dt>Employee ID</dt>
            <dd>{user.employeeId || 'None'}</dd>
            <dt>Stored in</dt>
            <dd>{user.source === 'directory' ? 'Directory' : 'Keycloak only'}</dd>
          </dl>
        </Panel>
        {user.source !== 'service' && <SignInPanel user={user} />}
        <RolesPanel user={user} />
        <GroupsPanel user={user} />
        <Panel title="Effective permissions" className="lg:col-span-2">
          <PermissionList permissions={user.permissions} />
        </Panel>
      </div>
      {dialog === 'edit' && <EditUser user={user} onClose={close} />}
      {dialog === 'delete' && <DeleteUser user={user} onClose={close} />}
      {dialog === 'disable' && (
        <Confirm
          title={`Disable ${fullName(user)}?`}
          action="Disable account"
          pending={update.isPending}
          onConfirm={() => update.mutate({ enabled: false }, { onSuccess: close })}
          onClose={close}
        >
          They are signed out of every application now and cannot sign in, neither through single sign-on nor
          directly against the directory. Groups and roles stay as they are.
        </Confirm>
      )}
    </>
  );
}

function SignInPanel({ user }: { user: UserDetail }) {
  const can = useCan();
  const [resetting, setResetting] = useState(false);
  const affects = ['users'];
  const signOut = useChange({
    request: () => [`/users/${user.id}/sessions`, 'DELETE'],
    affects,
    done: 'Signed out everywhere',
  });
  const removeMfa = useChange({
    request: () => [`/users/${user.id}/mfa`, 'DELETE'],
    affects,
    done: 'Second factor removed',
  });
  const unlock = useChange({
    request: () => [`/users/${user.id}/lockout`, 'DELETE'],
    affects,
    done: 'Unlocked',
  });
  const credentials = user.manageable && can('users:credentials');

  return (
    <Panel
      title="Sign-in"
      actions={credentials && <Button onClick={() => setResetting(true)}>Reset password</Button>}
    >
      <ul className="divide-y divide-line text-sm">
        {user.lockedOut && (
          <li className="flex items-center justify-between gap-3 px-4 py-2.5">
            <span className="text-danger">Temporarily locked after too many failed attempts</span>
            {credentials && (
              <Button onClick={() => unlock.mutate()} disabled={unlock.isPending}>
                Unlock
              </Button>
            )}
          </li>
        )}
        {user.pendingActions.includes('UPDATE_PASSWORD') && (
          <li className="px-4 py-2.5">Has to choose a new password at the next sign-in</li>
        )}
        <li className="flex items-center justify-between gap-3 px-4 py-2.5">
          <span>
            {user.mfa.length ? 'Second factor set up' : 'No second factor yet'}
            {user.mfa[0] && (
              <span className="block text-soft">
                Added <Time value={user.mfa[0].createdAt} />
              </span>
            )}
          </span>
          {credentials && user.mfa.length > 0 && (
            <Button onClick={() => removeMfa.mutate()} disabled={removeMfa.isPending}>
              Remove
            </Button>
          )}
        </li>
        {user.sessions.map((session) => (
          <li key={session.id} className="px-4 py-2.5">
            Signed in from {session.ipAddress}
            <span className="block text-soft">
              {session.apps.join(', ')}, active <Time value={session.lastSeenAt} />
            </span>
          </li>
        ))}
        {user.sessions.length === 0 && <li className="px-4 py-2.5 text-soft">Not signed in anywhere</li>}
        {user.sessions.length > 0 && user.manageable && can('sessions:revoke') && (
          <li className="px-4 py-2.5">
            <Button onClick={() => signOut.mutate()} disabled={signOut.isPending}>
              Sign out everywhere
            </Button>
          </li>
        )}
      </ul>
      {resetting && <ResetPassword user={user} onClose={() => setResetting(false)} />}
    </Panel>
  );
}

function ResetPassword({ user, onClose }: { user: UserDetail; onClose: () => void }) {
  const reset = useChange<'temporary' | 'email', { temporaryPassword?: string }>({
    request: (method) => [`/users/${user.id}/password-reset`, 'POST', { method }],
    affects: ['users'],
  });
  if (reset.data?.temporaryPassword) {
    return (
      <OneTimeSecret
        title="Temporary password"
        note={`Give this to ${fullName(user)} over a trusted channel, after making sure it is really them. It is shown only once.`}
        value={reset.data.temporaryPassword}
        onClose={onClose}
      />
    );
  }
  return (
    <Dialog title={`Reset password for ${fullName(user)}`} onClose={onClose}>
      {reset.data ? (
        <p className="text-sm">A link was sent to {user.email}. It is valid for one hour.</p>
      ) : (
        <div className="grid gap-3 text-sm">
          <Button
            tone="primary"
            disabled={reset.isPending || !user.email}
            onClick={() => reset.mutate('email')}
          >
            Email a link to {user.email || 'nobody, no address on file'}
          </Button>
          <Button disabled={reset.isPending} onClick={() => reset.mutate('temporary')}>
            Create a temporary password
          </Button>
          <p className="text-soft">
            A temporary password replaces the current one immediately and signs the person out everywhere. The
            link lets them choose a new password themselves.
          </p>
        </div>
      )}
    </Dialog>
  );
}

function RolesPanel({ user }: { user: UserDetail }) {
  const can = useCan();
  const allowed = user.manageable && can('roles:assign');
  const roles = useApi<RoleSummary[]>('/roles', { enabled: allowed });
  const change = useChange<{ roleId: string; granted: boolean }>({
    request: ({ roleId, granted }) => [`/users/${user.id}/roles/${roleId}`, granted ? 'PUT' : 'DELETE'],
    affects: AFFECTS,
  });
  const available = (roles.data ?? []).filter(
    (r) => !user.roles.some((own) => own.id === r.id && own.direct),
  );
  return (
    <Panel title="Roles">
      {user.roles.length === 0 ? (
        <Empty>No roles.</Empty>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {user.roles.map((role) => (
            <li key={role.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0">
                {can('roles:read') ? (
                  <Link to={`/roles/${role.id}`} className="font-medium text-accent hover:underline">
                    {role.name}
                  </Link>
                ) : (
                  <span className="font-medium">{role.name}</span>
                )}
                <span className="block text-soft">{roleOrigin(role)}</span>
              </span>
              {allowed && role.direct && (
                <Button
                  onClick={() => change.mutate({ roleId: role.id, granted: false })}
                  disabled={change.isPending}
                  aria-label={`Revoke ${role.name}`}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {allowed && (
        <Picker
          label="Grant a role"
          options={available.map((r) => ({ value: r.id, label: r.name }))}
          pending={change.isPending}
          onPick={(roleId) => change.mutate({ roleId, granted: true })}
        />
      )}
    </Panel>
  );
}

function GroupsPanel({ user }: { user: UserDetail }) {
  const can = useCan();
  const allowed = user.manageable && user.source !== 'service' && can('groups:members');
  const groups = useApi<GroupNode[]>('/groups', { enabled: allowed });
  const change = useChange<{ groupId: string; member: boolean }>({
    request: ({ groupId, member }) => [`/users/${user.id}/groups/${groupId}`, member ? 'PUT' : 'DELETE'],
    affects: AFFECTS,
  });
  const available = flatten(groups.data ?? []).filter(
    ({ group }) => !user.groups.some((g) => g.id === group.id),
  );
  return (
    <Panel title="Groups">
      {user.groups.length === 0 ? (
        <Empty>Not in any group.</Empty>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {user.groups.map((group) => (
            <li key={group.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <Link to={`/groups/${group.id}`} className="font-medium text-accent hover:underline">
                {group.path}
              </Link>
              {allowed && (
                <Button
                  onClick={() => change.mutate({ groupId: group.id, member: false })}
                  disabled={change.isPending}
                  aria-label={`Remove from ${group.path}`}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {allowed && (
        <Picker
          label="Add to a group"
          options={available.map(({ group }) => ({ value: group.id, label: group.path }))}
          pending={change.isPending}
          onPick={(groupId) => change.mutate({ groupId, member: true })}
        />
      )}
    </Panel>
  );
}

export function Picker({
  label,
  options,
  pending,
  onPick,
}: {
  label: string;
  options: { value: string; label: string }[];
  pending: boolean;
  onPick: (value: string) => void;
}) {
  return (
    <div className="border-t border-line px-4 py-3">
      <Select
        aria-label={label}
        value=""
        disabled={pending || options.length === 0}
        onChange={(e) => e.target.value && onPick(e.target.value)}
      >
        <option value="">{label}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

function EditUser({ user, onClose }: { user: UserDetail; onClose: () => void }) {
  const update = useChange<UpdateUserInput>({
    request: (input) => [`/users/${user.id}`, 'PATCH', input],
    affects: AFFECTS,
    done: 'Saved',
  });
  const errors = update.error?.body.fields ?? {};
  return (
    <Dialog title="Edit profile" onClose={onClose} wide>
      <Form
        submit="Save"
        pending={update.isPending}
        onCancel={onClose}
        onSubmit={(values) => update.mutate(values, { onSuccess: onClose })}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" name="firstName" defaultValue={user.firstName} error={errors.firstName} />
          <Field label="Last name" name="lastName" defaultValue={user.lastName} error={errors.lastName} />
          <Field label="Email" name="email" type="email" defaultValue={user.email} error={errors.email} />
          <Field label="Job title" name="jobTitle" defaultValue={user.jobTitle} error={errors.jobTitle} />
          <Field
            label="Department"
            name="department"
            defaultValue={user.department}
            error={errors.department}
          />
          <Field
            label="Employee ID"
            name="employeeId"
            defaultValue={user.employeeId}
            error={errors.employeeId}
          />
        </div>
      </Form>
    </Dialog>
  );
}

function DeleteUser({ user, onClose }: { user: UserDetail; onClose: () => void }) {
  const navigate = useNavigate();
  const remove = useChange({
    request: () => [`/users/${user.id}`, 'DELETE'],
    affects: ['groups'],
    done: 'Deleted',
  });
  return (
    <Confirm
      title={`Delete ${fullName(user)}?`}
      action="Delete account"
      pending={remove.isPending}
      onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/users') })}
      onClose={onClose}
    >
      The account disappears from Keycloak and from the directory. This cannot be undone. If the person may
      come back, or you need to keep their access on record, disable the account instead.
      {user.sessions.length > 0 && <Badge tone="warn">Currently signed in</Badge>}
    </Confirm>
  );
}
