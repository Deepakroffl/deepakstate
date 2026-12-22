import { useState } from 'react';
import { api } from '../lib/api.js';
import { fmt, label } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { ActionForm, Badge, Button, Confirm, CopyLink, Field, Input, Modal, PageHeader, Query, Select } from '../components/ui.jsx';
import { useProjects, useTeam, projectOptions } from './Leads.jsx';

function Member({ m }) {
  const { isAdmin, role, user, zone } = useSession();
  const [removing, setRemoving] = useState(false);
  const [resetUrl, setResetUrl] = useState('');
  const [resetError, setResetError] = useState('');
  const editable = isAdmin && m.active && m.role !== 'OWNER' && m.userId !== user.id && (m.role !== 'ADMIN' || role === 'OWNER');
  return (
    <li className="card flex flex-wrap items-center justify-between gap-2" data-zone={zone}>
      <div><p className="font-medium">{m.name} {!m.active && <Badge tone="amber">Removed</Badge>}</p><p className="text-sm text-slate-600">{m.email}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        {editable ? (
          <ActionForm className="flex items-center gap-2" submit="Change role" variant="secondary" action={(v) => api.patch(`/team/${m.userId}`, v)}>
            <div><Select name="role" aria-label={`Role for ${m.name}`} defaultValue={m.role} options={role === 'OWNER' ? ['ADMIN', 'MANAGER', 'AGENT'] : ['MANAGER', 'AGENT']} /></div>
          </ActionForm>
        ) : <Badge tone="blue">{label(m.role)}</Badge>}
        {role === 'OWNER' && m.active && m.userId !== user.id && <Confirm trigger="Make owner" title={`Transfer ownership to ${m.name}?`} message="You will become an admin." confirm="Transfer ownership" action={async () => { await api.post(`/team/${m.userId}/transfer-ownership`); window.location.reload(); }} />}
        {editable && <Button small onClick={async () => {
          setResetError('');
          try { setResetUrl((await api.post(`/team/${m.userId}/reset-link`)).resetUrl); } catch (e) { setResetError(e.message); }
        }}>Password reset link</Button>}
        {editable && <Button small variant="danger" onClick={() => setRemoving(true)}>Remove</Button>}
      </div>
      {resetError && <p role="alert" className="w-full text-sm text-red-700">{resetError}</p>}
      <Modal open={Boolean(resetUrl)} onClose={() => setResetUrl('')} title={`Reset link for ${m.name}`}>
        {resetUrl && <CopyLink url={resetUrl} note="Send this privately to them only. It works once and expires in 1 hour." />}
      </Modal>
      <Modal open={removing} onClose={() => setRemoving(false)} title={`Remove ${m.name}?`} description="They lose access immediately. Lead history is kept.">
        {removing && (
          <ActionForm submit="Remove from workspace" variant="danger" onDone={() => setRemoving(false)} action={(v) => api.post(`/team/${m.userId}/deactivate`, v)}>
            <Field label="Their open leads"><Select name="leadAction" options={[{ value: 'reassign', label: 'Reassign to eligible teammates' }, { value: 'unassign', label: 'Leave unassigned' }]} /></Field>
          </ActionForm>
        )}
      </Modal>
    </li>
  );
}

export default function Team() {
  const { isAdmin, role, zone } = useSession();
  const q = useTeam();
  const projects = useProjects();
  const [inviteUrl, setInviteUrl] = useState('');
  return (
    <>
      <PageHeader title="Team" />
      {isAdmin && (
        <section className="card mb-4">
          <h2 className="mb-2 font-semibold">Invite a team member</h2>
          <ActionForm
            submit="Create invite link" resetOnDone onDone={(d) => setInviteUrl(d.inviteUrl)}
            action={(v) => api.post('/team/invitations', { email: v.email, role: v.role, projectIds: v.projectId ? [v.projectId] : [] })}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Email"><Input type="email" name="email" required /></Field>
              <Field label="Role"><Select name="role" defaultValue="AGENT" options={role === 'OWNER' ? ['AGENT', 'MANAGER', 'ADMIN'] : ['AGENT', 'MANAGER']} /></Field>
              <Field label="Add to project"><Select name="projectId" placeholder="Later" options={projectOptions(projects)} /></Field>
            </div>
          </ActionForm>
          {inviteUrl && <div className="mt-2"><CopyLink url={inviteUrl} note="Send this to the person you invited. It works once and expires in 7 days." /></div>}
        </section>
      )}
      <Query q={q}>
        {({ members, invitations }) => (
          <>
            <ul className="space-y-2">{members.map((m) => <Member key={m.userId} m={m} />)}</ul>
            {invitations.length > 0 && (
              <>
                <h2 className="mt-4 mb-2 font-semibold">Pending invitations</h2>
                <ul className="space-y-2">
                  {invitations.map((i) => (
                    <li key={i.id} className="card flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>{i.email} · {label(i.role)} · expires {fmt(i.expiresAt, zone)}</span>
                      <Confirm trigger="Revoke" title="Revoke this invitation?" action={() => api.del(`/team/invitations/${i.id}`)} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </Query>
    </>
  );
}
