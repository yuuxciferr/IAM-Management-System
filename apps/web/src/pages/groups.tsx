import type { CreateGroupInput, GroupDetail, GroupNode, RoleSummary } from '@iam/contracts';
import { FolderPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useApi, useCan, useChange } from '../api.ts';
import {
  Button,
  Confirm,
  Dialog,
  Empty,
  Field,
  Form,
  Loaded,
  PageHeader,
  Panel,
  SelectField,
  Table,
} from '../ui/index.tsx';
import { fullName, UserStatus } from './shared.tsx';
import { Picker } from './user.tsx';
import { flatten } from './users.tsx';

const AFFECTS = ['groups', 'users', 'roles', 'directory'];

export function GroupsPage() {
  const can = useCan();
  const groups = useApi<GroupNode[]>('/groups');
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title="Groups"
        intro="Groups live in the directory. Members get the roles of their group and of every group above it."
        actions={
          can('groups:manage') && (
            <Button tone="primary" onClick={() => setCreating(true)}>
              <FolderPlus size={16} /> New group
            </Button>
          )
        }
      />
      <Panel>
        <Loaded of={groups}>
          {(tree) => (tree.length === 0 ? <Empty>No groups yet.</Empty> : <Tree nodes={tree} />)}
        </Loaded>
      </Panel>
      {creating && <CreateGroup tree={groups.data ?? []} onClose={() => setCreating(false)} />}
    </>
  );
}

function Tree({ nodes, nested }: { nodes: GroupNode[]; nested?: boolean }) {
  return (
    <ul className={nested ? 'ml-4 border-l border-line' : 'divide-y divide-line'}>
      {nodes.map((node) => (
        <li key={node.id}>
          <Link to={`/groups/${node.id}`} className="block px-4 py-2.5 text-sm hover:bg-sunken">
            <span className="font-medium text-accent">{node.name}</span>
            {node.description && <span className="ml-3 text-soft">{node.description}</span>}
          </Link>
          {node.children.length > 0 && <Tree nodes={node.children} nested />}
        </li>
      ))}
    </ul>
  );
}

function CreateGroup({ tree, onClose }: { tree: GroupNode[]; onClose: () => void }) {
  const navigate = useNavigate();
  const create = useChange<CreateGroupInput, { id: string }>({
    request: (input) => ['/groups', 'POST', input],
    affects: AFFECTS,
    done: 'Group created',
  });
  const errors = create.error?.body.fields ?? {};
  return (
    <Dialog title="New group" onClose={onClose}>
      <Form
        submit="Create group"
        pending={create.isPending}
        onCancel={onClose}
        onSubmit={({ name = '', description, parentId }) =>
          create.mutate(
            { name, description, parentId: parentId || null },
            { onSuccess: ({ id }) => navigate(`/groups/${id}`) },
          )
        }
      >
        <Field label="Name" name="name" autoFocus error={errors.name} hint="Cannot be changed later" />
        <Field label="Description" name="description" error={errors.description} />
        <SelectField label="Inside" name="parentId" defaultValue="">
          <option value="">Top level</option>
          {flatten(tree).map(({ group }) => (
            <option key={group.id} value={group.id}>
              {group.path}
            </option>
          ))}
        </SelectField>
      </Form>
    </Dialog>
  );
}

export function GroupPage() {
  const { id = '' } = useParams();
  const group = useApi<GroupDetail>(`/groups/${id}`);
  return <Loaded of={group}>{(data) => <Group group={data} />}</Loaded>;
}

function Group({ group }: { group: GroupDetail }) {
  const can = useCan();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);
  const roles = useApi<RoleSummary[]>('/roles', { enabled: can('roles:assign') });
  const update = useChange<{ description: string }>({
    request: (input) => [`/groups/${group.id}`, 'PATCH', input],
    affects: AFFECTS,
    done: 'Saved',
  });
  const remove = useChange({
    request: () => [`/groups/${group.id}`, 'DELETE'],
    affects: ['users'],
    done: 'Deleted',
  });
  const setRole = useChange<{ roleId: string; granted: boolean }>({
    request: ({ roleId, granted }) => [`/groups/${group.id}/roles/${roleId}`, granted ? 'PUT' : 'DELETE'],
    affects: AFFECTS,
  });
  const removeMember = useChange<string>({
    request: (userId) => [`/users/${userId}/groups/${group.id}`, 'DELETE'],
    affects: AFFECTS,
  });

  return (
    <>
      <PageHeader
        back={{ to: '/groups', label: 'Groups' }}
        title={group.name}
        intro={group.description}
        actions={
          can('groups:manage') && (
            <>
              <Button onClick={() => setDialog('edit')}>Edit</Button>
              <Button tone="danger" onClick={() => setDialog('delete')}>
                Delete
              </Button>
            </>
          )
        }
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title={`Members (${group.members.length})`}>
          {group.members.length === 0 ? (
            <Empty>Nobody is a direct member. Add people from their own page.</Empty>
          ) : (
            <Table head={['Name', 'Department', 'Status', '']}>
              {group.members.map((user) => (
                <tr key={user.id}>
                  <td>
                    <Link to={`/users/${user.id}`} className="font-medium text-accent hover:underline">
                      {fullName(user)}
                    </Link>
                  </td>
                  <td>{user.department}</td>
                  <td>
                    <UserStatus user={user} />
                  </td>
                  <td className="text-right">
                    {can('groups:members') && (
                      <Button
                        onClick={() => removeMember.mutate(user.id)}
                        disabled={removeMember.isPending}
                        aria-label={`Remove ${fullName(user)}`}
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
        <Panel title="Roles for members">
          <ul className="divide-y divide-line text-sm">
            {group.roles.map((role) => (
              <li key={role.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="font-medium">{role.name}</span>
                {can('roles:assign') && (
                  <Button
                    onClick={() => setRole.mutate({ roleId: role.id, granted: false })}
                    disabled={setRole.isPending}
                    aria-label={`Revoke ${role.name}`}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
            {group.inheritedRoles.map((role) => (
              <li key={role.id} className="px-4 py-2.5">
                <span className="font-medium">{role.name}</span>
                <span className="block text-soft">Inherited from a parent group</span>
              </li>
            ))}
          </ul>
          {group.roles.length + group.inheritedRoles.length === 0 && (
            <Empty>This group grants nothing.</Empty>
          )}
          {can('roles:assign') && (
            <Picker
              label="Grant a role"
              options={(roles.data ?? [])
                .filter((r) => !group.roles.some((own) => own.id === r.id))
                .map((r) => ({ value: r.id, label: r.name }))}
              pending={setRole.isPending}
              onPick={(roleId) => setRole.mutate({ roleId, granted: true })}
            />
          )}
        </Panel>
      </div>
      {dialog === 'edit' && (
        <Dialog title="Edit group" onClose={() => setDialog(null)}>
          <Form
            submit="Save"
            pending={update.isPending}
            onCancel={() => setDialog(null)}
            onSubmit={({ description = '' }) =>
              update.mutate({ description }, { onSuccess: () => setDialog(null) })
            }
          >
            <Field label="Description" name="description" defaultValue={group.description} autoFocus />
          </Form>
        </Dialog>
      )}
      {dialog === 'delete' && (
        <Confirm
          title={`Delete ${group.name}?`}
          action="Delete group"
          pending={remove.isPending}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/groups') })}
          onClose={() => setDialog(null)}
        >
          The group is removed from the directory. Its {group.members.length} direct members keep their
          accounts but lose the roles they have through it.
        </Confirm>
      )}
    </>
  );
}
