import type { ActivityEntry, Page } from '@iam/contracts';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { query, useApi } from '../api.ts';
import {
  Badge,
  Button,
  Empty,
  Loaded,
  PageHeader,
  Panel,
  Search,
  Select,
  Table,
  Time,
} from '../ui/index.tsx';

const EVENTS: Record<string, string> = {
  LOGIN: 'Signed in',
  LOGIN_ERROR: 'Sign-in failed',
  LOGOUT: 'Signed out',
  CLIENT_LOGIN: 'Service signed in',
  UPDATE_PASSWORD: 'Changed password',
  UPDATE_CREDENTIAL: 'Changed a credential',
  REMOVE_CREDENTIAL: 'Removed a credential',
  UPDATE_TOTP: 'Set up second factor',
  RESET_PASSWORD: 'Reset password',
  SEND_RESET_PASSWORD: 'Asked for a password reset',
  EXECUTE_ACTIONS: 'Completed a requested action',
  CUSTOM_REQUIRED_ACTION: 'Completed a requested action',
  CODE_TO_TOKEN_ERROR: 'Sign-in could not be completed',
  REFRESH_TOKEN_ERROR: 'Session could not be renewed',
  USER_DISABLED_BY_TEMPORARY_LOCKOUT: 'Locked for a while after failed attempts',
};
const REASONS: Record<string, string> = {
  invalid_user_credentials: 'Wrong password or code',
  user_not_found: 'Unknown user',
  user_disabled: 'Account disabled',
  user_temporarily_disabled: 'Account temporarily locked',
};

const readable = (code: string) => {
  const text = code.toLowerCase().replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Newest first, with a cursor per page so entries that arrive meanwhile do not shift the list. */
export function usePages() {
  const [cursors, setCursors] = useState<number[]>([]);
  return {
    before: cursors.at(-1),
    reset: () => setCursors([]),
    controls: (next: number | null) =>
      (cursors.length > 0 || next !== null) && (
        <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
          <Button disabled={cursors.length === 0} onClick={() => setCursors((c) => c.slice(0, -1))}>
            Newer
          </Button>
          <Button disabled={next === null} onClick={() => next !== null && setCursors((c) => [...c, next])}>
            Older
          </Button>
        </div>
      ),
  };
}

export function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const pages = usePages();
  const search = params.get('search') ?? '';
  const result = params.get('result') ?? '';
  const kind = params.get('kind') ?? 'sign-in';
  const activity = useApi<Page<ActivityEntry>>(
    `/activity${query({ search, result, kind, before: pages.before, limit: 50 })}`,
    { refetchInterval: 15_000 },
  );
  const set = (key: string, value: string) => {
    pages.reset();
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  };
  return (
    <>
      <PageHeader
        title="Sign-in activity"
        intro={
          kind === 'admin'
            ? "Changes made in Keycloak without this console, for example in Keycloak's own admin interface. There should be few of them."
            : 'What the identity provider recorded, for all applications.'
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <Search
          label="Search person, application or address"
          value={search}
          onChange={(value) => set('search', value)}
        />
        <Select
          aria-label="Source"
          value={kind}
          onChange={(e) => set('kind', e.target.value)}
          className="max-w-56"
        >
          <option value="sign-in">Sign-ins and sessions</option>
          <option value="admin">Changes outside the console</option>
        </Select>
        <Select
          aria-label="Result"
          value={result}
          onChange={(e) => set('result', e.target.value)}
          className="max-w-40"
        >
          <option value="">Any result</option>
          <option value="success">Successful</option>
          <option value="error">Failed</option>
        </Select>
      </div>
      <Panel>
        <Loaded of={activity}>
          {({ items, next }) => (
            <>
              {items.length === 0 ? (
                <Empty>Nothing recorded.</Empty>
              ) : (
                <Table
                  head={['When', 'Who', 'What', kind === 'admin' ? 'Resource' : 'Application', 'Address']}
                >
                  {items.map((entry) => (
                    <tr key={entry.id}>
                      <td className="text-soft">
                        <Time value={entry.at} />
                      </td>
                      <td>
                        {entry.kind === 'sign-in' && entry.userId ? (
                          <Link
                            to={`/users/${entry.userId}`}
                            className="font-medium text-accent hover:underline"
                          >
                            {entry.username ?? entry.userId}
                          </Link>
                        ) : (
                          (entry.username ?? entry.userId ?? 'Unknown')
                        )}
                      </td>
                      <td>
                        <span className="flex flex-wrap items-center gap-1.5">
                          {EVENTS[entry.type] ?? readable(entry.type)}
                          {entry.error && (
                            <Badge tone="danger">{REASONS[entry.error] ?? readable(entry.error)}</Badge>
                          )}
                        </span>
                      </td>
                      <td className="break-all">
                        {entry.kind === 'admin' ? String(entry.detail.resource ?? '') : entry.clientId}
                      </td>
                      <td className="text-soft tabular-nums">{entry.ip}</td>
                    </tr>
                  ))}
                </Table>
              )}
              {pages.controls(next)}
            </>
          )}
        </Loaded>
      </Panel>
    </>
  );
}
