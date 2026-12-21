import type { CreateRoleInput, PermissionRef, RoleDetail, RoleSummary } from '@iam/contracts';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useApi, useCan, useChange } from '../api.ts';
import {
  Badge,
  Button,
  Confirm,
  Dialog,
  Empty,
  Field,
  Form,
  Loaded,
  PageHeader,
  Panel,
  Table,
} from '../ui/index.tsx';
import { fullName, PermissionList } from './shared.tsx';

export function RolesPage() {
  const can = useCan();
  const roles = useApi<RoleSummary[]>('/roles');
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title="Roles"
        intro="A role bundles permissions from one or more applications. Grant it to a person, or to a group so that every member gets it."
        actions={
          can('roles:manage') && (
            <Button tone="primary" onClick={() => setCreating(true)}>
              <Plus size={16} /> New role
            </Button>
          )
        }
      />
      <Panel>
        <Loaded of={roles}>
          {(items) => (
            <Table head={['Role', 'Purpose', '']}>
              {items.map((role) => (
                <tr key={role.id} className="hover:bg-sunken">
                  <td className="whitespace-nowrap">
                    <Link to={`/roles/${role.id}`} className="font-medium text-accent hover:underline">
                      {role.name}
                    </Link>
                  </td>
                  <td className="w-full text-soft">{role.description}</td>
                  <td>{role.builtIn && <Badge>Built in</Badge>}</td>
                </tr>
              ))}
            </Table>
          )}
        </Loaded>
      </Panel>
      {creating && <CreateRole onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateRole({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const create = useChange<CreateRoleInput, { id: string }>({
    request: (input) => ['/roles', 'POST', input],
    affects: ['roles'],
    done: 'Role created. Now choose its permissions.',
  });
  const errors = create.error?.body.fields ?? {};
  return (
    <Dialog title="New role" onClose={onClose}>
      <Form
        submit="Create role"
        pending={create.isPending}
        onCancel={onClose}
        onSubmit={({ name = '', description }) =>
          create.mutate({ name, description }, { onSuccess: ({ id }) => navigate(`/roles/${id}`) })
        }
      >
        <Field label="Name" name="name" autoFocus error={errors.name} hint="Cannot be changed later" />
        <Field label="Purpose" name="description" error={errors.description} />
      </Form>
    </Dialog>
  );
}

export function RolePage() {
  const { id = '' } = useParams();
  const role = useApi<RoleDetail>(`/roles/${id}`);
  return <Loaded of={role}>{(data) => <Role role={data} />}</Loaded>;
}

function Role({ role }: { role: RoleDetail }) {
  const can = useCan();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'permissions' | 'delete' | null>(null);
  const remove = useChange({
    request: () => [`/roles/${role.id}`, 'DELETE'],
    affects: ['users', 'groups'],
    done: 'Deleted',
  });
  const editable = can('roles:manage') && !role.builtIn;
  return (
    <>
      <PageHeader
        back={{ to: '/roles', label: 'Roles' }}
        title={role.name}
        intro={role.description}
        actions={
          editable ? (
            <Button tone="danger" onClick={() => setDialog('delete')}>
              Delete
            </Button>
          ) : (
            role.builtIn && <Badge>Built in, cannot be changed</Badge>
          )
        }
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel
          title="Permissions"
          actions={editable && <Button onClick={() => setDialog('permissions')}>Choose permissions</Button>}
        >
          <PermissionList permissions={role.permissions} />
        </Panel>
        <Panel title="Granted to">
          {role.groups.length + role.users.length === 0 ? (
            <Empty>Nobody has this role.</Empty>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {role.groups.map((group) => (
                <li key={group.id} className="px-4 py-2.5">
                  <Link to={`/groups/${group.id}`} className="font-medium text-accent hover:underline">
                    {group.path}
                  </Link>
                  <span className="block text-soft">Group, including its subgroups</span>
                </li>
              ))}
              {role.users.map((user) => (
                <li key={user.id} className="px-4 py-2.5">
                  <Link to={`/users/${user.id}`} className="font-medium text-accent hover:underline">
                    {fullName(user)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {dialog === 'permissions' && <ChoosePermissions role={role} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <Confirm
          title={`Delete ${role.name}?`}
          action="Delete role"
          pending={remove.isPending}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/roles') })}
          onClose={() => setDialog(null)}
        >
          Everyone who has this role loses its permissions, including {role.groups.length} groups and{' '}
          {role.users.length} people it is assigned to directly.
        </Confirm>
      )}
    </>
  );
}

function ChoosePermissions({ role, onClose }: { role: RoleDetail; onClose: () => void }) {
  const catalogue = useApi<PermissionRef[]>('/permissions');
  const [selected, setSelected] = useState(() => new Set(role.permissions.map((p) => p.id)));
  const save = useChange<string[]>({
    request: (permissionIds) => [`/roles/${role.id}/permissions`, 'PUT', { permissionIds }],
    affects: ['roles', 'users'],
    done: 'Permissions saved',
  });
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <Dialog title={`Permissions of ${role.name}`} onClose={onClose} wide>
      <Form
        submit="Save permissions"
        pending={save.isPending}
        onCancel={onClose}
        onSubmit={() => save.mutate([...selected], { onSuccess: onClose })}
      >
        <div className="-mx-5 max-h-[55dvh] overflow-y-auto border-y border-line px-5 py-3">
          <Loaded of={catalogue}>
            {(items) => (
              <div className="grid gap-5">
                {[...Map.groupBy(items, (p) => p.app)].map(([app, permissions]) => (
                  <fieldset key={app}>
                    <legend className="mb-1.5 text-sm font-semibold">{app}</legend>
                    <div className="grid gap-1 sm:grid-cols-2">
                      {permissions.map((p) => (
                        <label key={p.id} className="flex gap-2.5 rounded p-1.5 text-sm hover:bg-sunken">
                          <input
                            type="checkbox"
                            className="mt-0.5 size-4 accent-accent"
                            checked={selected.has(p.id)}
                            onChange={() => toggle(p.id)}
                          />
                          <span>
                            {p.name}
                            <span className="block text-soft">{p.description}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            )}
          </Loaded>
        </div>
      </Form>
    </Dialog>
  );
}
