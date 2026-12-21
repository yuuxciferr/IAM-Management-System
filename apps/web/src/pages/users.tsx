import type { CreateUserInput, GroupNode, UserSummary } from '@iam/contracts';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { query, useApi, useCan, useChange } from '../api.ts';
import {
  Button,
  Dialog,
  Empty,
  Field,
  Form,
  Loaded,
  OneTimeSecret,
  PageHeader,
  Panel,
  Search,
  Select,
  SelectField,
  Table,
} from '../ui/index.tsx';
import { fullName, UserStatus } from './shared.tsx';

const PAGE_SIZE = 25;

export function UsersPage() {
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const page = Number(params.get('page') ?? 1);
  const search = params.get('search') ?? '';
  const enabled = params.get('enabled') ?? '';
  const users = useApi<{ items: UserSummary[]; total: number }>(
    `/users${query({ search, enabled, page, pageSize: PAGE_SIZE })}`,
  );
  const set = (values: Record<string, string>) =>
    setParams((current) => {
      const next = { ...Object.fromEntries(current), page: '1', ...values };
      return Object.fromEntries(Object.entries(next).filter(([k, v]) => v && !(k === 'page' && v === '1')));
    });

  return (
    <>
      <PageHeader
        title="People"
        actions={
          can('users:create') && (
            <Button tone="primary" onClick={() => setCreating(true)}>
              <UserPlus size={16} /> Add person
            </Button>
          )
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <Search
          label="Search name, username or email"
          value={search}
          onChange={(value) => set({ search: value })}
        />
        <Select
          aria-label="Status"
          value={enabled}
          onChange={(e) => set({ enabled: e.target.value })}
          className="max-w-40"
        >
          <option value="">Any status</option>
          <option value="true">Active</option>
          <option value="false">Disabled</option>
        </Select>
      </div>
      <Panel>
        <Loaded of={users}>
          {({ items, total }) =>
            items.length === 0 ? (
              <Empty>Nobody matches.</Empty>
            ) : (
              <>
                <Table head={['Name', 'Username', 'Email', 'Department', 'Status']}>
                  {items.map((user) => (
                    <tr key={user.id} className="hover:bg-sunken">
                      <td className="whitespace-nowrap">
                        <Link to={`/users/${user.id}`} className="font-medium text-accent hover:underline">
                          {fullName(user)}
                        </Link>
                        {user.jobTitle && <span className="block text-soft">{user.jobTitle}</span>}
                      </td>
                      <td>{user.username}</td>
                      <td>{user.email}</td>
                      <td>{user.department}</td>
                      <td>
                        <UserStatus user={user} />
                      </td>
                    </tr>
                  ))}
                </Table>
                <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-sm text-soft tabular-nums">
                  <span>
                    {(page - 1) * PAGE_SIZE + 1} to {(page - 1) * PAGE_SIZE + items.length} of {total}
                  </span>
                  <span className="flex gap-2">
                    <Button disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}>
                      Previous
                    </Button>
                    <Button
                      disabled={page * PAGE_SIZE >= total}
                      onClick={() => set({ page: String(page + 1) })}
                    >
                      Next
                    </Button>
                  </span>
                </div>
              </>
            )
          }
        </Loaded>
      </Panel>
      {creating && <CreateUser onClose={() => setCreating(false)} />}
    </>
  );
}

export function flatten(nodes: GroupNode[], depth = 0): { group: GroupNode; depth: number }[] {
  return nodes.flatMap((group) => [{ group, depth }, ...flatten(group.children, depth + 1)]);
}

function CreateUser({ onClose }: { onClose: () => void }) {
  const can = useCan();
  const navigate = useNavigate();
  const groups = useApi<GroupNode[]>('/groups', { enabled: can('groups:members') });
  const create = useChange<CreateUserInput, { id: string; temporaryPassword: string }>({
    request: (input) => ['/users', 'POST', input],
    affects: ['users', 'groups', 'directory'],
  });
  const errors = create.error?.body.fields ?? {};

  if (create.data) {
    const { id, temporaryPassword } = create.data;
    return (
      <OneTimeSecret
        title="Account created"
        note="Give this temporary password to the person over a trusted channel. It is shown only once and has to be changed at the first sign-in."
        value={temporaryPassword}
        onClose={() => navigate(`/users/${id}`)}
      />
    );
  }
  return (
    <Dialog title="Add person" onClose={onClose} wide>
      <Form
        submit="Create account"
        pending={create.isPending}
        onCancel={onClose}
        onSubmit={({ groupId, ...values }) =>
          create.mutate({ ...(values as unknown as CreateUserInput), groupIds: groupId ? [groupId] : [] })
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" name="firstName" autoFocus error={errors.firstName} />
          <Field label="Last name" name="lastName" error={errors.lastName} />
          <Field
            label="Username"
            name="username"
            autoCapitalize="none"
            error={errors.username}
            hint="Cannot be changed later"
          />
          <Field label="Email" name="email" type="email" error={errors.email} />
          <Field label="Job title" name="jobTitle" error={errors.jobTitle} />
          <Field label="Department" name="department" error={errors.department} />
          <Field label="Employee ID" name="employeeId" error={errors.employeeId} />
          {can('groups:members') && (
            <SelectField label="Group" name="groupId" defaultValue="">
              <option value="">None yet</option>
              {flatten(groups.data ?? []).map(({ group }) => (
                <option key={group.id} value={group.id}>
                  {group.path.slice(1).replaceAll('/', ' / ')}
                </option>
              ))}
            </SelectField>
          )}
        </div>
      </Form>
    </Dialog>
  );
}
