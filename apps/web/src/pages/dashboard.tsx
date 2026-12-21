import type { Dashboard } from '@iam/contracts';
import { Link } from 'react-router';
import { useApi } from '../api.ts';
import { Badge, Empty, Loaded, PageHeader, Panel, Time } from '../ui/index.tsx';
import { SignInChart } from '../ui/sign-in-chart.tsx';
import { AuditTable } from './shared.tsx';

function Figure({ label, value, note, to }: { label: string; value: number; note?: string; to: string }) {
  return (
    <Link to={to} className="block px-4 py-3.5 hover:bg-sunken">
      <span className="block text-sm text-soft">{label}</span>
      <span className="text-2xl font-semibold">{value.toLocaleString()}</span>
      {note && <span className="ml-2 text-sm text-soft">{note}</span>}
    </Link>
  );
}

export function DashboardPage() {
  const dashboard = useApi<Dashboard>('/dashboard', { refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title="Overview" />
      <Loaded of={dashboard}>
        {(data) => {
          const sessions = data.activeSessions.reduce((sum, s) => sum + s.count, 0);
          return (
            <div className="grid gap-5">
              {!data.directoryReachable && (
                <p className="rounded-lg border border-danger/40 bg-danger-wash px-4 py-3 text-sm text-danger">
                  The directory is not reachable. People from the directory cannot sign in until it is back.{' '}
                  <Link to="/directory" className="font-medium underline">
                    See the details
                  </Link>
                </p>
              )}
              <div className="grid grid-cols-2 divide-line rounded-lg border border-line bg-surface max-lg:gap-y-px lg:grid-cols-4 lg:divide-x">
                <Figure
                  label="People"
                  value={data.users.total}
                  note={data.users.disabled ? `${data.users.disabled} disabled` : undefined}
                  to="/users"
                />
                <Figure label="Groups" value={data.groups} to="/groups" />
                <Figure label="Connected applications" value={data.apps} to="/apps" />
                <Figure label="Application sessions" value={sessions} to="/activity" />
              </div>
              <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Panel title="Sign-ins, last 24 hours">
                  <SignInChart data={data.signIns} />
                </Panel>
                <Panel title="Repeated failures, last hour">
                  {data.suspicious.length === 0 ? (
                    <Empty>Nothing unusual.</Empty>
                  ) : (
                    <ul className="divide-y divide-line text-sm">
                      {data.suspicious.map((s) => (
                        <li
                          key={s.kind + s.subject}
                          className="flex items-center justify-between gap-3 px-4 py-2.5"
                        >
                          <span className="min-w-0">
                            <Link
                              to={`/activity?search=${encodeURIComponent(s.subject)}`}
                              className="block truncate font-medium hover:underline"
                            >
                              {s.subject}
                            </Link>
                            <span className="text-soft">
                              {s.kind === 'account' ? 'One account, ' : 'Many accounts from one address, '}
                              <Time value={s.lastAt} />
                            </span>
                          </span>
                          <Badge tone="danger">{s.failures} failures</Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </Panel>
              </div>
              {data.recentChanges && (
                <Panel
                  title="Recent changes"
                  actions={
                    <Link to="/audit" className="text-sm text-accent hover:underline">
                      Full audit trail
                    </Link>
                  }
                >
                  {data.recentChanges.length ? (
                    <AuditTable entries={data.recentChanges} compact />
                  ) : (
                    <Empty>No changes have been made yet.</Empty>
                  )}
                </Panel>
              )}
            </div>
          );
        }}
      </Loaded>
    </>
  );
}
