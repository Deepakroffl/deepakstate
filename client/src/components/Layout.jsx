import { useEffect, useState } from 'react';
import { NavLink, Link, Outlet, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.js';
import { Button, Select } from './ui.jsx';

export default function Layout() {
  const { user, role, workspace, workspaces } = useSession();
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState(null);
  const client = useQueryClient();
  const location = useLocation();
  const unread = useQuery({ queryKey: ['unread'], queryFn: () => api.get('/notifications'), refetchInterval: 60_000 }).data?.unread ?? 0;

  useEffect(() => { setMenu(false); }, [location.pathname]);
  useEffect(() => {
    const socket = io({ withCredentials: true });
    socket.on('notification', (n) => { setToast(n); client.invalidateQueries(); });
    return () => socket.close();
  }, [client]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);

  const links = [
    ['/', 'Dashboard'], ['/leads', 'Leads'], ['/follow-ups', 'Follow-ups'], ['/projects', 'Projects'],
    ...(role === 'AGENT' ? [] : [['/team', 'Team']]), ['/reports', 'Reports'], ['/settings', 'Settings'],
  ];
  return (
    <div className="min-h-screen md:flex">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-white focus:p-2">Skip to content</a>
      <header className="flex items-center justify-between bg-brand-900 px-4 py-2 text-white md:hidden">
        <Link to="/" className="font-bold">DeepakState</Link>
        <div className="flex gap-2">
          <Link to="/notifications" className="btn btn-secondary btn-sm" aria-label={`Notifications, ${unread} unread`}>🔔 {unread}</Link>
          <Button small aria-expanded={menu} onClick={() => setMenu(!menu)}>Menu</Button>
        </div>
      </header>
      <nav aria-label="Main" className={`${menu ? 'block' : 'hidden'} bg-brand-900 p-3 text-white md:sticky md:top-0 md:flex md:h-screen md:w-56 md:shrink-0 md:flex-col`}>
        <Link to="/" className="mb-4 hidden items-center gap-2 px-2 text-lg font-bold md:flex"><img src="/favicon.svg" alt="" className="h-7 w-7" /> DeepakState</Link>
        <ul className="space-y-1">
          {links.map(([to, text]) => (
            <li key={to}><NavLink to={to} end={to === '/'} className={({ isActive }) => `block rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-white font-semibold text-brand-900' : 'hover:bg-brand-700'}`}>{text}</NavLink></li>
          ))}
          <li className="hidden md:block"><NavLink to="/notifications" className={({ isActive }) => `flex justify-between rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-white font-semibold text-brand-900' : 'hover:bg-brand-700'}`}>Notifications {unread > 0 && <span className="rounded-full bg-amber-500 px-2 text-xs font-bold text-slate-900">{unread}<span className="sr-only"> unread</span></span>}</NavLink></li>
        </ul>
        <div className="mt-4 space-y-2 border-t border-white/20 pt-3 text-sm md:mt-auto">
          <p className="px-1">{user.name}<span className="block text-xs text-white/70">{workspace.name} · {role.toLowerCase()}</span></p>
          {workspaces.length > 1 && (
            <div className="text-slate-900"><Select aria-label="Workspace" value={workspace.id} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} onChange={async (e) => { await api.post('/auth/switch-workspace', { workspaceId: e.target.value }); window.location.assign('/'); }} /></div>
          )}
          <Button small onClick={async () => { await api.post('/auth/logout'); window.location.assign('/login'); }}>Sign out</Button>
        </div>
      </nav>
      <main id="main" className="min-w-0 flex-1 p-4 md:p-6"><div className="mx-auto max-w-6xl"><Outlet /></div></main>
      <div aria-live="polite" className="fixed right-3 bottom-3 z-30 max-w-xs">
        {toast && (
          <div className="card border-brand-600 shadow-lg">
            <p className="font-semibold">{toast.title}</p><p className="text-sm">{toast.body}</p>
            <div className="mt-2 flex gap-2">{toast.link && <Link className="btn btn-primary btn-sm" to={toast.link} onClick={() => setToast(null)}>Open</Link>}<Button small onClick={() => setToast(null)}>Dismiss</Button></div>
          </div>
        )}
      </div>
    </div>
  );
}
