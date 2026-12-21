import type { Me, Permission } from '@iam/contracts';
import {
  Activity,
  AppWindow,
  FolderTree,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  Network,
  ScrollText,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { NavLink, Outlet, useSearchParams } from 'react-router';
import { api, useCan, useMe } from './api.ts';
import { Button } from './ui/index.tsx';

const NAVIGATION: { to: string; label: string; icon: LucideIcon; needs: Permission }[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, needs: 'users:read' },
  { to: '/users', label: 'People', icon: Users, needs: 'users:read' },
  { to: '/groups', label: 'Groups', icon: FolderTree, needs: 'groups:read' },
  { to: '/roles', label: 'Roles', icon: ShieldCheck, needs: 'roles:read' },
  { to: '/apps', label: 'Applications', icon: AppWindow, needs: 'apps:read' },
  { to: '/directory', label: 'Directory', icon: Network, needs: 'directory:read' },
  { to: '/activity', label: 'Sign-in activity', icon: Activity, needs: 'audit:read' },
  { to: '/audit', label: 'Audit trail', icon: ScrollText, needs: 'audit:read' },
];

async function signOut() {
  const { url } = await api<{ url: string }>('/auth/logout', 'POST');
  window.location.assign(url);
}

const signIn = () => {
  const here = window.location.pathname + window.location.search;
  window.location.assign(
    `/auth/login?returnTo=${encodeURIComponent(here.startsWith('/?error') ? '/' : here)}`,
  );
};

function Mark() {
  return <img src="/icon.svg" alt="" width={28} height={28} />;
}

export function Layout() {
  const me = useMe();
  const can = useCan();
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="border-b border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-r lg:border-b-0">
        <div className="flex items-center gap-2.5 px-4 py-3.5">
          <Mark />
          <span className="truncate font-semibold">{me.organization}</span>
        </div>
        <nav
          aria-label="Main"
          className="flex gap-1 overflow-x-auto px-2 pb-2 lg:flex-col lg:overflow-visible"
        >
          {NAVIGATION.filter((item) => can(item.needs)).map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm whitespace-nowrap ${
                  isActive
                    ? 'bg-accent-wash font-semibold text-accent'
                    : 'text-soft hover:bg-sunken hover:text-ink'
                }`
              }
            >
              <Icon size={17} aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 lg:mt-auto">
          <a
            href={me.accountUrl}
            className="min-w-0 text-sm hover:underline"
            title="Password and second factor"
          >
            <span className="block truncate font-medium">{me.name}</span>
            <span className="block truncate text-soft">My account</span>
          </a>
          <button
            type="button"
            onClick={signOut}
            className="rounded p-2 text-soft hover:bg-sunken hover:text-ink"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-6xl min-w-0 px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}

function Centered({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="w-full max-w-sm">
        <Mark />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 mb-6 text-soft">{children}</p>
        {action}
      </div>
    </main>
  );
}

export function SignedOut() {
  const [params] = useSearchParams();
  const error = params.get('error');
  return (
    <Centered
      title="IAM Console"
      action={
        <Button tone="primary" onClick={signIn}>
          Sign in
        </Button>
      }
    >
      {error === 'expired'
        ? 'That sign-in took too long and has expired. Please start again.'
        : error
          ? 'The sign-in could not be completed. Please try again, and contact your administrator if it keeps happening.'
          : 'Manage people, groups, roles and applications.'}
    </Centered>
  );
}

export function NoAccess({ me }: { me: Me }) {
  return (
    <Centered title="No access to this console" action={<Button onClick={signOut}>Sign out</Button>}>
      You are signed in as {me.name}, but none of your roles include administration. Ask an administrator if
      you need access.
    </Centered>
  );
}

export function Unavailable({ retry }: { retry: () => void }) {
  return (
    <Centered title="The console is not available" action={<Button onClick={retry}>Try again</Button>}>
      The administration service did not answer. It may still be starting.
    </Centered>
  );
}
