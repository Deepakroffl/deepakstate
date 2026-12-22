import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { fmt, label } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { ActionForm, Button, Confirm, Field, Input, Notice, PageHeader, Pager, Query, Select, useAction } from '../components/ui.jsx';
import { useProjects, projectOptions } from './Leads.jsx';

const CATEGORIES = [['ASSIGNMENT', 'Lead assignments'], ['FOLLOWUP', 'Follow-up reminders'], ['VISIT', 'Site visits'], ['ESCALATION', 'Overdue escalations'], ['TEAM', 'Team and project changes']];

const toBytes = (s) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function PushOptIn() {
  const { features } = useSession();
  const [message, setMessage] = useState('');
  const supported = 'serviceWorker' in navigator && 'PushManager' in window;
  const enable = useAction(async () => {
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notification permission was not granted in this browser.');
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(features.vapidPublicKey) });
    return api.post('/notifications/push-subscriptions', sub.toJSON());
  }, () => setMessage('Push is on for this browser.'));
  const disable = useAction(async () => {
    const sub = await (await navigator.serviceWorker.getRegistration('/sw.js'))?.pushManager.getSubscription();
    if (sub) { await api.del('/notifications/push-subscriptions', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
  }, () => setMessage('Push is off for this browser.'));
  if (!features.push) return <Notice tone="amber">Browser push is not configured on this server. In-app notifications still work.</Notice>;
  if (!supported) return <Notice tone="amber">This browser does not support push notifications.</Notice>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={() => enable.mutate()} busy={enable.isPending}>Turn on push in this browser</Button>
      <Button onClick={() => disable.mutate()}>Turn off</Button>
      <span role="status" className="text-sm">{enable.error?.message || message}</span>
    </div>
  );
}

function Preferences() {
  const q = useQuery({ queryKey: ['preferences'], queryFn: () => api.get('/notifications/preferences') });
  return (
    <section className="card">
      <h2 className="mb-2 font-semibold">My notifications</h2>
      <Query q={q}>
        {(p) => (
          <div className="space-y-3">
            {!p.configured.email && <Notice tone="amber">Email delivery is not configured on this server. In-app notifications still work.</Notice>}
            <PushOptIn />
            <ActionForm
              action={(v) => api.put('/notifications/preferences', {
                email: Object.fromEntries(CATEGORIES.map(([c]) => [c, v[`email_${c}`] === 'on'])),
                push: Object.fromEntries(CATEGORIES.map(([c]) => [c, v[`push_${c}`] === 'on'])),
                quietStart: v.quietStart, quietEnd: v.quietEnd,
              })}
            >
              <table className="w-full max-w-lg"><thead><tr><th className="th">Type</th><th className="th">Email</th><th className="th">Push</th></tr></thead>
                <tbody>{CATEGORIES.map(([c, text]) => <tr key={c}><td className="td">{text}</td>{['email', 'push'].map((ch) => <td key={ch} className="td"><input type="checkbox" aria-label={`${text} by ${ch}`} name={`${ch}_${c}`} defaultChecked={p[ch][c]} /></td>)}</tr>)}</tbody></table>
              <div className="grid max-w-lg grid-cols-2 gap-3">
                <Field label="Quiet hours from"><Input type="time" name="quietStart" defaultValue={p.quietStart} /></Field>
                <Field label="Quiet hours to"><Input type="time" name="quietEnd" defaultValue={p.quietEnd} /></Field>
              </div>
              <p className="text-xs text-slate-500">Quiet hours delay email and push only. In-app notifications are always recorded.</p>
            </ActionForm>
          </div>
        )}
      </Query>
    </section>
  );
}

function WorkspaceSettings() {
  const { workspace } = useSession();
  return (
    <section className="card">
      <h2 className="mb-2 font-semibold">Workspace</h2>
      <ActionForm
        action={(v) => api.patch('/settings/workspace', { name: v.name, timezone: v.timezone, reminderLeadMinutes: Number(v.reminderLeadMinutes), escalationMinutes: Number(v.escalationMinutes), responseSlaMinutes: Number(v.responseSlaMinutes) })}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input name="name" defaultValue={workspace.name} required /></Field>
          <Field label="Timezone"><Input name="timezone" defaultValue={workspace.timezone} required /></Field>
          <Field label="Remind before a follow-up (minutes)"><Input type="number" name="reminderLeadMinutes" min={5} max={1440} defaultValue={workspace.reminderLeadMinutes} /></Field>
          <Field label="Escalate overdue after (minutes)"><Input type="number" name="escalationMinutes" min={5} max={10080} defaultValue={workspace.escalationMinutes} /></Field>
          <Field label="First-response target (minutes)"><Input type="number" name="responseSlaMinutes" min={1} max={10080} defaultValue={workspace.responseSlaMinutes} /></Field>
        </div>
      </ActionForm>
    </section>
  );
}

function Integrations() {
  const { zone } = useSession();
  const q = useQuery({ queryKey: ['credentials'], queryFn: () => api.get('/settings/credentials') });
  const projects = useProjects();
  const [secret, setSecret] = useState(null);
  return (
    <section className="card">
      <h2 className="mb-1 font-semibold">Lead intake API (Google Sheets and ad platforms)</h2>
      <p className="mb-2 text-sm text-slate-600">No platform is connected automatically. Create a key, then send leads from your sheet script or automation tool. See docs/INTEGRATIONS.md.</p>
      <Query q={q}>
        {({ credentials, endpoint }) => (
          <div className="space-y-3">
            <p className="text-sm break-all">Endpoint: <code>{endpoint}</code></p>
            {secret && <Notice tone="amber"><p>{secret.note}</p><p className="mt-1 break-all">Key ID: <code>{secret.keyId}</code></p><p className="break-all">Secret: <code>{secret.secret}</code></p></Notice>}
            <ActionForm className="flex flex-wrap items-end gap-2" submit="Create key" resetOnDone action={(v) => api.post('/settings/credentials', v)} onDone={setSecret}>
              <Field label="Name"><Input name="name" required placeholder="Google Sheet - Meta leads" /></Field>
              <Field label="Leads go to"><Select name="projectId" required placeholder="Choose project" options={projectOptions(projects)} /></Field>
            </ActionForm>
            <ul className="divide-y divide-slate-100 text-sm">
              {credentials.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{c.name} · {c.revokedAt ? 'Revoked' : c.lastUsedAt ? `Last lead received ${fmt(c.lastUsedAt, zone)}` : 'No leads received yet'}<span className="block text-xs break-all text-slate-500">Key ID {c.id}</span></span>
                  {!c.revokedAt && <Confirm trigger="Revoke" title="Revoke this key?" message="Anything using it stops sending leads." action={() => api.del(`/settings/credentials/${c.id}`)} />}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Query>
    </section>
  );
}

function AuditTrail() {
  const { zone } = useSession();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['audit', page], queryFn: () => api.get(`/settings/audit?page=${page}`) });
  return (
    <section className="card">
      <h2 className="mb-2 font-semibold">Audit log</h2>
      <Query q={q}>
        {({ entries, total }) => (
          <>
            <ul className="divide-y divide-slate-100 text-sm">{entries.map((e) => <li key={e.id} className="py-1.5">{label(e.action.replace(/\./g, ' ').toUpperCase())} · {e.actorName} · <span className="text-slate-500">{fmt(e.createdAt, zone)}</span></li>)}</ul>
            <Pager page={page} pageSize={50} total={total} onPage={setPage} />
          </>
        )}
      </Query>
    </section>
  );
}

export default function Settings() {
  const { isAdmin, user } = useSession();
  return (
    <>
      <PageHeader title="Settings" />
      <div className="space-y-4">
        <section className="card">
          <h2 className="font-semibold">Account</h2>
          <p className="mb-2 text-sm text-slate-600">{user.name} · {user.email}</p>
          <ActionForm className="max-w-sm space-y-3" submit="Change password" resetOnDone action={(v) => api.post('/auth/change-password', v)}>
            <Field label="Current password"><Input type="password" name="currentPassword" autoComplete="current-password" required /></Field>
            <Field label="New password" hint="At least 10 characters. Other sessions are signed out."><Input type="password" name="password" autoComplete="new-password" minLength={10} required /></Field>
          </ActionForm>
        </section>
        <Preferences />
        {isAdmin && <><WorkspaceSettings /><Integrations /><AuditTrail /></>}
      </div>
    </>
  );
}
