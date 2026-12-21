import type { Me } from '@iam/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { MeContext, RequestError, useApi } from './api.ts';
import { Layout, NoAccess, SignedOut, Unavailable } from './layout.tsx';
import { ActivityPage } from './pages/activity.tsx';
import { AppPage, AppsPage } from './pages/apps.tsx';
import { AuditPage } from './pages/audit.tsx';
import { DashboardPage } from './pages/dashboard.tsx';
import { DirectoryPage } from './pages/directory.tsx';
import { GroupPage, GroupsPage } from './pages/groups.tsx';
import { RolePage, RolesPage } from './pages/roles.tsx';
import { UserPage } from './pages/user.tsx';
import { UsersPage } from './pages/users.tsx';
import { Empty } from './ui/index.tsx';
import { ToastProvider } from './ui/toast.tsx';
import './styles.css';

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (count, error) =>
        !(error instanceof RequestError && error.status < 500 && error.status > 0) && count < 2,
    },
  },
});

function App() {
  // Polling notices a session that ended elsewhere, for example through single logout.
  const me = useApi<Me>('/me', { refetchInterval: 60_000 });
  if (me.error?.status === 401) return <SignedOut />;
  if (!me.data) return me.error ? <Unavailable retry={() => me.refetch()} /> : null;
  if (me.data.permissions.length === 0) return <NoAccess me={me.data} />;
  return (
    <MeContext value={me.data}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<DashboardPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="users/:id" element={<UserPage />} />
          <Route path="groups" element={<GroupsPage />} />
          <Route path="groups/:id" element={<GroupPage />} />
          <Route path="roles" element={<RolesPage />} />
          <Route path="roles/:id" element={<RolePage />} />
          <Route path="apps" element={<AppsPage />} />
          <Route path="apps/:id" element={<AppPage />} />
          <Route path="directory" element={<DirectoryPage />} />
          <Route path="activity" element={<ActivityPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="*" element={<Empty>This page does not exist.</Empty>} />
        </Route>
      </Routes>
    </MeContext>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ToastProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
