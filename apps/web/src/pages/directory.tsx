import type { DirectoryStatus, SyncResult } from '@iam/contracts';
import { RefreshCw } from 'lucide-react';
import { useApi, useCan, useChange } from '../api.ts';
import { Badge, Button, Empty, Loaded, PageHeader, Panel, Table } from '../ui/index.tsx';

const interval = (seconds: number) =>
  seconds <= 0 ? 'Off' : seconds >= 3600 ? `Every ${seconds / 3600} hours` : `Every ${seconds / 60} minutes`;

export function DirectoryPage() {
  const can = useCan();
  const status = useApi<DirectoryStatus>('/directory');
  const sync = useChange<void, SyncResult>({
    request: () => ['/directory/sync', 'POST', {}],
    affects: ['directory', 'users', 'groups'],
    done: 'Synchronisation finished',
  });
  return (
    <>
      <PageHeader
        title="Directory"
        intro="OpenLDAP holds people and groups. Keycloak reads and writes it live, and imports changes made elsewhere on a schedule."
        actions={
          can('directory:sync') && (
            <Button tone="primary" onClick={() => sync.mutate()} disabled={sync.isPending}>
              <RefreshCw size={16} className={sync.isPending ? 'animate-spin' : ''} />
              {sync.isPending ? 'Synchronising' : 'Synchronise now'}
            </Button>
          )
        }
      />
      <Loaded of={status}>
        {(data) => (
          <div className="grid gap-5">
            <Panel>
              <dl className="grid gap-x-6 gap-y-4 px-4 py-4 text-sm sm:grid-cols-2 lg:grid-cols-3 [&_dt]:text-soft">
                <div>
                  <dt>Connection</dt>
                  <dd className="mt-0.5">
                    {data.reachable ? (
                      <Badge tone="accent">Connected in {data.latencyMs} ms</Badge>
                    ) : (
                      <Badge tone="danger">Not reachable</Badge>
                    )}
                    {data.error && <span className="mt-1 block text-danger">{data.error}</span>}
                  </dd>
                </div>
                <div>
                  <dt>Server</dt>
                  <dd>{data.url}</dd>
                </div>
                <div>
                  <dt>Base DN</dt>
                  <dd>{data.baseDn}</dd>
                </div>
                <div>
                  <dt>Entries</dt>
                  <dd>
                    {data.people} people, {data.groups} groups
                  </dd>
                </div>
                <div>
                  <dt>Import of changes</dt>
                  <dd>{interval(data.changedSyncSeconds)}</dd>
                </div>
                <div>
                  <dt>Full import</dt>
                  <dd>{interval(data.fullSyncSeconds)}</dd>
                </div>
              </dl>
              {sync.data && (
                <p className="border-t border-line px-4 py-3 text-sm text-soft">
                  Last run: {sync.data.users.added} people added, {sync.data.users.updated} checked,{' '}
                  {sync.data.users.removed} removed. {sync.data.groups.added} groups added,{' '}
                  {sync.data.groups.updated} checked.
                  {sync.data.users.failed + sync.data.groups.failed > 0 &&
                    ` ${sync.data.users.failed + sync.data.groups.failed} failed, see the Keycloak log.`}
                </p>
              )}
            </Panel>
            <Panel title="Differences between the directory and Keycloak">
              {data.drift.length === 0 ? (
                <Empty>{data.reachable ? 'None. Both agree.' : 'Cannot be compared right now.'}</Empty>
              ) : (
                <Table head={['Name', 'What is different']}>
                  {data.drift.map((item) => (
                    <tr key={item.kind + item.name}>
                      <td className="font-medium whitespace-nowrap">{item.name}</td>
                      <td className="w-full">{item.detail}</td>
                    </tr>
                  ))}
                </Table>
              )}
            </Panel>
          </div>
        )}
      </Loaded>
    </>
  );
}
