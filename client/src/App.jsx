import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { QueryCache, MutationCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { api } from './lib/api.js';
import { SessionContext } from './lib/session.js';
import { Loading, ErrorState, Empty } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import { Login, Signup, Verify, Forgot, Reset, Invite } from './pages/Auth.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Leads from './pages/Leads.jsx';
import LeadDetail from './pages/LeadDetail.jsx';
import FollowUps from './pages/FollowUps.jsx';
import Projects, { ProjectDetail } from './pages/Projects.jsx';
import Team from './pages/Team.jsx';
import Import, { ImportResult } from './pages/Import.jsx';
import Reports from './pages/Reports.jsx';
import Notifications from './pages/Notifications.jsx';
import Settings from './pages/Settings.jsx';

function Gate() {
  // "Signed out" is data (null), not an error, so refetching never remounts the public screens.
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get('/auth/me').catch((e) => { if (e.status === 401) return null; throw e; }) });
  if (me.isPending) return <Loading />;
  const signedOut = me.data === null;
  if (me.isError && me.data === undefined) return <div className="mx-auto mt-20 max-w-md"><ErrorState error={me.error} retry={() => me.refetch()} /></div>;
  return (
    <Routes>
      <Route path="/verify" element={<Verify />} />
      <Route path="/reset" element={<Reset />} />
      <Route path="/invite" element={<Invite />} />
      <Route path="/forgot" element={<Forgot />} />
      {signedOut ? (
        <>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </>
      ) : (
        <Route element={<SessionContext.Provider value={me.data}><Layout /></SessionContext.Provider>}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/leads" element={<Leads />} />
          <Route path="/leads/:id" element={<LeadDetail />} />
          <Route path="/follow-ups" element={<FollowUps />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/:id" element={<ProjectDetail />} />
          <Route path="/team" element={<Team />} />
          <Route path="/import" element={<Import />} />
          <Route path="/import/:id" element={<ImportResult />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Empty title="Page not found"><Link className="link" to="/">Go to the dashboard</Link></Empty>} />
        </Route>
      )}
    </Routes>
  );
}

// A session that expires mid-use sends the person to sign in.
const onError = (e) => { if (e.code === 'UNAUTHENTICATED') queryClient.setQueryData(['me'], null); };
const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { retry: (count, e) => !(e.status >= 400 && e.status < 500) && count < 2, staleTime: 5000 } },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter><Gate /></BrowserRouter>
    </QueryClientProvider>
  );
}
