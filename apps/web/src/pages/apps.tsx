import type {
  AppDetail,
  AppSummary,
  AppType,
  CreateAppInput,
  CreatePermissionInput,
  UpdateAppInput,
} from '@iam/contracts';
import { Plus } from 'lucide-react';
import { useId, useState } from 'react';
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
  OneTimeSecret,
  PageHeader,
  Panel,
  Table,
} from '../ui/index.tsx';

const TYPES: Record<AppType, { name: string; description: string }> = {
  web: { name: 'Web application', description: 'Runs on a server that can keep a secret' },
  spa: { name: 'Browser or mobile app', description: 'Cannot keep a secret, protected by PKCE' },
  service: { name: 'Service', description: 'Machine to machine, nobody signs in' },
  api: { name: 'API', description: 'Accepts tokens and defines permissions' },
};

const CREATABLE = ['web', 'spa', 'service'] as const;

export function AppsPage() {
  const can = useCan();
  const apps = useApi<AppSummary[]>('/apps');
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title="Applications"
        intro="Applications that rely on this platform for sign-in, through OpenID Connect and OAuth 2.0."
        actions={
          can('apps:manage') && (
            <Button tone="primary" onClick={() => setCreating(true)}>
              <Plus size={16} /> Register application
            </Button>
          )
        }
      />
      <Panel>
        <Loaded of={apps}>
          {(items) => (
            <Table head={['Name', 'Client ID', 'Type', '']}>
              {items.map((app) => (
                <tr key={app.id} className="hover:bg-sunken">
                  <td>
                    <Link to={`/apps/${app.id}`} className="font-medium text-accent hover:underline">
                      {app.name}
                    </Link>
                    {app.description && <span className="block text-soft">{app.description}</span>}
                  </td>
                  <td className="whitespace-nowrap">{app.clientId}</td>
                  <td className="whitespace-nowrap">{TYPES[app.type].name}</td>
                  <td>
                    <span className="flex gap-1">
                      {app.builtIn && <Badge>Built in</Badge>}
                      {!app.enabled && <Badge tone="danger">Disabled</Badge>}
                    </span>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Loaded>
      </Panel>
      {creating && <CreateApp onClose={() => setCreating(false)} />}
    </>
  );
}

const lines = (value: string | undefined) =>
  (value ?? '')
    .split(/\s+/)
    .map((line) => line.trim())
    .filter(Boolean);

function RedirectUris({ defaultValue, error }: { defaultValue?: string; error?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        Redirect URIs
      </label>
      <textarea
        id={id}
        name="redirectUris"
        rows={3}
        defaultValue={defaultValue}
        placeholder="https://app.example.org/callback"
        aria-invalid={error ? true : undefined}
        className="w-full rounded-md border border-line bg-surface px-3 py-2 text-sm placeholder:text-soft/70 aria-invalid:border-danger"
      />
      <p className={`mt-1 text-xs ${error ? 'text-danger' : 'text-soft'}`}>
        {error ?? 'One per line, exactly as the application sends them'}
      </p>
    </div>
  );
}

/** Errors for list items arrive as "redirectUris.0". */
const uriError = (fields: Record<string, string>) =>
  Object.entries(fields).find(([key]) => key.startsWith('redirectUris'))?.[1];

function CreateApp({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [type, setType] = useState<CreateAppInput['type']>('web');
  const create = useChange<CreateAppInput, { id: string; secret: string | null }>({
    request: (input) => ['/apps', 'POST', input],
    affects: ['apps', 'permissions'],
  });
  const errors = create.error?.body.fields ?? {};
  if (create.data?.secret) {
    const { id, secret } = create.data;
    return (
      <OneTimeSecret
        title="Client secret"
        note="Put this into the application's configuration now. It is shown only once, but you can replace it at any time."
        value={secret}
        onClose={() => navigate(`/apps/${id}`)}
      />
    );
  }
  return (
    <Dialog title="Register application" onClose={onClose}>
      <Form
        submit="Register"
        pending={create.isPending}
        onCancel={onClose}
        onSubmit={({ clientId = '', name = '', description, redirectUris }) =>
          create.mutate(
            {
              clientId,
              name,
              description,
              type,
              redirectUris: type === 'service' ? [] : lines(redirectUris),
            },
            { onSuccess: ({ id, secret }) => !secret && navigate(`/apps/${id}`) },
          )
        }
      >
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">Type</legend>
          {CREATABLE.map((key) => (
            <label
              key={key}
              className="flex gap-2.5 rounded-md border border-line px-3 py-2 text-sm has-checked:border-accent has-checked:bg-accent-wash"
            >
              <input
                type="radio"
                name="type"
                className="accent-accent"
                checked={type === key}
                onChange={() => setType(key)}
              />
              <span>
                <span className="font-medium">{TYPES[key].name}</span>
                <span className="block text-soft">{TYPES[key].description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Field label="Name" name="name" error={errors.name} />
        <Field label="Client ID" name="clientId" error={errors.clientId} hint="Cannot be changed later" />
        <Field label="Description" name="description" error={errors.description} />
        {type !== 'service' && <RedirectUris error={uriError(errors)} />}
      </Form>
    </Dialog>
  );
}

export function AppPage() {
  const { id = '' } = useParams();
  const app = useApi<AppDetail>(`/apps/${id}`);
  return <Loaded of={app}>{(data) => <Application app={data} />}</Loaded>;
}

function Application({ app }: { app: AppDetail }) {
  const can = useCan();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'permission' | 'rotate' | null>(null);
  const close = () => setDialog(null);
  const update = useChange<UpdateAppInput>({
    request: (input) => [`/apps/${app.id}`, 'PATCH', input],
    affects: ['apps'],
    done: 'Saved',
  });
  const remove = useChange({
    request: () => [`/apps/${app.id}`, 'DELETE'],
    affects: ['roles', 'permissions'],
    done: 'Deleted',
  });
  const rotate = useChange<void, { secret: string }>({
    request: () => [`/apps/${app.id}/secret`, 'POST', {}],
    affects: ['apps'],
  });
  const addPermission = useChange<CreatePermissionInput>({
    request: (input) => [`/apps/${app.id}/permissions`, 'POST', input],
    affects: ['apps', 'permissions'],
    done: 'Permission added',
  });
  const removePermission = useChange<string>({
    request: (id) => [`/apps/${app.id}/permissions/${id}`, 'DELETE'],
    affects: ['apps', 'permissions', 'roles'],
    done: 'Permission removed',
  });
  const interactive = app.type === 'web' || app.type === 'spa';
  const editable = can('apps:manage') && !app.builtIn;
  const errors = update.error?.body.fields ?? {};
  const permissionErrors = addPermission.error?.body.fields ?? {};

  return (
    <>
      <PageHeader
        back={{ to: '/apps', label: 'Applications' }}
        title={app.name}
        intro={app.description}
        actions={
          editable ? (
            <>
              <Button onClick={() => setDialog('edit')}>Edit</Button>
              {app.type !== 'spa' && <Button onClick={() => setDialog('rotate')}>Replace secret</Button>}
              <Button onClick={() => update.mutate({ enabled: !app.enabled })} disabled={update.isPending}>
                {app.enabled ? 'Disable' : 'Enable'}
              </Button>
              <Button tone="danger" onClick={() => setDialog('delete')}>
                Delete
              </Button>
            </>
          ) : (
            app.builtIn && <Badge>Part of the platform</Badge>
          )
        }
      />
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="Connection">
          <dl className="grid gap-3 px-4 py-3 text-sm [&_dd]:break-all [&_dt]:text-soft">
            <div>
              <dt>Client ID</dt>
              <dd>{app.clientId}</dd>
            </div>
            <div>
              <dt>Type</dt>
              <dd>
                {TYPES[app.type].name} {!app.enabled && <Badge tone="danger">Disabled</Badge>}
              </dd>
            </div>
            {interactive && (
              <div>
                <dt>Redirect URIs</dt>
                {app.redirectUris.length ? (
                  app.redirectUris.map((uri) => <dd key={uri}>{uri}</dd>)
                ) : (
                  <dd>None</dd>
                )}
              </div>
            )}
            <div>
              <dt>Discovery document</dt>
              <dd>
                <a href={app.endpoints.discovery} className="text-accent hover:underline">
                  {app.endpoints.discovery}
                </a>
              </dd>
            </div>
            {app.serviceAccountUserId && can('users:read') && (
              <div>
                <dt>Service account</dt>
                <dd>
                  <Link to={`/users/${app.serviceAccountUserId}`} className="text-accent hover:underline">
                    Manage what this service may do
                  </Link>
                </dd>
              </div>
            )}
          </dl>
        </Panel>
        <Panel
          title="Permissions it defines"
          actions={editable && <Button onClick={() => setDialog('permission')}>Add permission</Button>}
        >
          {app.permissions.length === 0 ? (
            <Empty>None. Add the actions this application protects, then bundle them into roles.</Empty>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {app.permissions.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span>
                    <span className="font-medium">{p.name}</span>
                    {p.description && <span className="block text-soft">{p.description}</span>}
                  </span>
                  {editable && (
                    <Button
                      onClick={() => removePermission.mutate(p.id)}
                      disabled={removePermission.isPending}
                      aria-label={`Remove ${p.name}`}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {dialog === 'edit' && (
        <Dialog title="Edit application" onClose={close}>
          <Form
            submit="Save"
            pending={update.isPending}
            onCancel={close}
            onSubmit={({ name, description, redirectUris }) =>
              update.mutate(
                {
                  name,
                  description,
                  ...(app.type === 'service' ? {} : { redirectUris: lines(redirectUris) }),
                },
                { onSuccess: close },
              )
            }
          >
            <Field label="Name" name="name" defaultValue={app.name} error={errors.name} />
            <Field
              label="Description"
              name="description"
              defaultValue={app.description}
              error={errors.description}
            />
            {app.type !== 'service' && (
              <RedirectUris defaultValue={app.redirectUris.join('\n')} error={uriError(errors)} />
            )}
          </Form>
        </Dialog>
      )}
      {dialog === 'permission' && (
        <Dialog title="Add permission" onClose={close}>
          <Form
            submit="Add"
            pending={addPermission.isPending}
            onCancel={close}
            onSubmit={({ name = '', description }) =>
              addPermission.mutate({ name, description }, { onSuccess: close })
            }
          >
            <Field
              label="Name"
              name="name"
              autoFocus
              error={permissionErrors.name}
              hint="resource:action, for example invoices:approve"
            />
            <Field label="Description" name="description" error={permissionErrors.description} />
          </Form>
        </Dialog>
      )}
      {dialog === 'rotate' &&
        (rotate.data ? (
          <OneTimeSecret
            title="New client secret"
            note="The previous secret no longer works. Update the application now."
            value={rotate.data.secret}
            onClose={() => {
              rotate.reset();
              close();
            }}
          />
        ) : (
          <Confirm
            title={`Replace the secret of ${app.name}?`}
            action="Replace secret"
            pending={rotate.isPending}
            onConfirm={() => rotate.mutate()}
            onClose={close}
          >
            The current secret stops working immediately. Sign-ins to the application fail until it has the
            new one.
          </Confirm>
        ))}
      {dialog === 'delete' && (
        <Confirm
          title={`Delete ${app.name}?`}
          action="Delete application"
          pending={remove.isPending}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/apps') })}
          onClose={close}
        >
          Nobody can sign in to it any more, and its {app.permissions.length} permissions are removed from
          every role.
        </Confirm>
      )}
    </>
  );
}
