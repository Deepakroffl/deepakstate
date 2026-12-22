import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { label } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { ActionForm, Badge, Button, Confirm, Empty, Field, Input, Modal, PageHeader, Query, Select, Textarea, useAction, Notice } from '../components/ui.jsx';
import { useProjects, useTeam } from './Leads.jsx';

const managers = (team) => (team.data?.members ?? []).filter((m) => m.active && m.role !== 'AGENT').map((m) => ({ value: m.userId, label: m.name }));

function ProjectFields({ project, team }) {
  const { isAdmin } = useSession();
  const metadata = Object.entries(project?.metadata ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  return (
    <>
      {isAdmin && <Field label="Project name"><Input name="name" defaultValue={project?.name} required minLength={2} /></Field>}
      <Field label="Description"><Textarea name="description" defaultValue={project?.description ?? ''} /></Field>
      <Field label="Location or address"><Input name="location" defaultValue={project?.location ?? ''} /></Field>
      {isAdmin && <Field label="Status"><Select name="status" defaultValue={project?.status ?? 'ACTIVE'} options={['ACTIVE', 'ON_HOLD', 'COMPLETED', 'ARCHIVED']} /></Field>}
      {isAdmin && team.data && <Field label="Project manager" hint="Receives unassigned-lead and overdue alerts."><Select name="managerId" defaultValue={project?.managerId ?? ''} placeholder="None (admins are alerted)" options={managers(team)} /></Field>}
      <Field label="Extra details" hint="One per line, like RERA number: TN/01/1234"><Textarea name="metadata" defaultValue={metadata} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoAssign" defaultChecked={project?.autoAssign ?? true} /> Assign new leads automatically</label>
      <Field label="Maximum open leads per person" hint="Leave empty for no limit."><Input name="capacity" type="number" min={1} defaultValue={project?.capacity ?? ''} /></Field>
    </>
  );
}

const projectValues = (v) => {
  const out = { ...v, autoAssign: v.autoAssign === 'on', capacity: v.capacity ? Number(v.capacity) : null };
  if ('managerId' in out) out.managerId = out.managerId || null;
  out.metadata = Object.fromEntries((v.metadata || '').split('\n').map((line) => line.split(/:(.*)/s).map((s) => s?.trim())).filter(([k, val]) => k && val));
  return out;
};

export default function Projects() {
  const { isAdmin } = useSession();
  const q = useProjects();
  const team = useTeam();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader title="Projects">{isAdmin && <Button variant="primary" onClick={() => setAdding(true)}>New project</Button>}</PageHeader>
      {adding && (
        <Modal open title="New project" onClose={() => setAdding(false)}>
          <ActionForm submit="Create project" transform={projectValues} action={(v) => api.post('/projects', v)} onDone={(p) => navigate(`/projects/${p.id}`)}><ProjectFields team={team} /></ActionForm>
        </Modal>
      )}
      <Query q={q}>
        {({ projects }) => (projects.length ? (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <li key={p.id} className="card">
                <div className="flex items-start justify-between gap-2"><Link className="link" to={`/projects/${p.id}`}>{p.name}</Link><Badge tone={p.status === 'ACTIVE' ? 'green' : 'grey'}>{label(p.status)}</Badge></div>
                <p className="text-sm text-slate-600">{p.location || 'No location'}</p>
                <p className="mt-2 text-sm">{p.openLeads} open lead{p.openLeads === 1 ? '' : 's'} · {p.members} member{p.members === 1 ? '' : 's'}</p>
              </li>
            ))}
          </ul>
        ) : <Empty title="No projects yet.">{isAdmin ? 'Create your first project to start receiving leads.' : 'Ask an admin to add you to a project.'}</Empty>)}
      </Query>
    </>
  );
}

function RemoveMember({ projectId, member }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="danger" onClick={() => setOpen(true)}>Remove</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Remove ${member.name}?`} description={`${member.openLeads ?? 0} open lead(s) are assigned to them on this project.`}>
        {open && (
          <ActionForm submit="Remove from project" variant="danger" onDone={() => setOpen(false)} action={(v) => api.post(`/projects/${projectId}/members/${member.userId}/remove`, v)}>
            <Field label="Their open leads"><Select name="leadAction" options={[{ value: 'reassign', label: 'Reassign to eligible teammates' }, { value: 'unassign', label: 'Leave unassigned' }]} /></Field>
          </ActionForm>
        )}
      </Modal>
    </>
  );
}

export function ProjectDetail() {
  const { id } = useParams();
  const { isAdmin, isLeader } = useSession();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['project', id], queryFn: () => api.get(`/projects/${id}`) });
  const team = useTeam();
  const [editing, setEditing] = useState(false);
  const toggle = useAction(({ userId, receivesLeads }) => api.put(`/projects/${id}/members/${userId}`, { receivesLeads }));
  const assignAll = useAction(() => api.post(`/projects/${id}/assign-unassigned`));
  return (
    <Query q={q}>
      {(p) => {
        const max = Math.max(1, p.capacity ?? 0, ...p.team.map((m) => m.openLeads ?? 0));
        const others = (team.data?.members ?? []).filter((m) => m.active && !p.team.some((t) => t.userId === m.userId));
        return (
          <>
            <PageHeader title={p.name}>
              <Link className="btn btn-secondary" to={`/leads?projectId=${p.id}`}>View leads</Link>
              {isLeader && <Button onClick={() => setEditing(true)}>Settings</Button>}
              {isAdmin && <Confirm small={false} trigger="Delete" title="Delete this project?" message="Only a project with no leads can be deleted. Otherwise archive it in Settings." confirm="Delete project" action={async () => { await api.del(`/projects/${p.id}`); navigate('/projects'); }} />}
            </PageHeader>
            <div className="card mb-4 text-sm">
              <p>{p.description || 'No description.'}</p>
              <p className="mt-1 text-slate-600">{p.location || 'No location'} · {label(p.status)} · Auto-assign {p.autoAssign ? 'on' : 'off'} · Capacity {p.capacity ?? 'unlimited'}</p>
              {Object.entries(p.metadata).map(([k, v]) => <p key={k} className="text-slate-600">{k}: {v}</p>)}
            </div>
            {isLeader && p.unassigned > 0 && (
              <div className="mb-4 flex flex-wrap items-center gap-2"><Notice tone="amber">{p.unassigned} lead(s) are unassigned.</Notice>
                <Button busy={assignAll.isPending} onClick={() => assignAll.mutate()}>Assign automatically now</Button>
                <Link className="link text-sm" to={`/leads?assigneeId=unassigned&projectId=${p.id}`}>Review them</Link>
                {assignAll.data && <span className="text-sm">{assignAll.data.assigned} assigned, {assignAll.data.remaining} still waiting.</span>}
                {assignAll.isError && <span role="alert" className="text-sm text-red-700">{assignAll.error.message}</span>}
              </div>
            )}
            <h2 className="mb-2 font-semibold">Team workload</h2>
            {p.team.length === 0 && <Empty title="No team members on this project." />}
            <ul className="space-y-2">
              {p.team.map((m) => (
                <li key={m.userId} className="card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><span className="font-medium">{m.name}</span> <Badge>{label(m.role)}</Badge>{p.managerId === m.userId && <Badge tone="blue">Project manager</Badge>}</div>
                    {isLeader && (
                      <div className="flex items-center gap-3">
                        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={m.receivesLeads} onChange={(e) => toggle.mutate({ userId: m.userId, receivesLeads: e.target.checked })} /> Receives new leads</label>
                        <RemoveMember projectId={p.id} member={m} />
                      </div>
                    )}
                  </div>
                  {m.openLeads !== undefined && (
                    <div className="mt-2 flex items-center gap-2 text-sm">
                      <div className="h-2 flex-1 rounded bg-slate-100" aria-hidden="true"><div className="h-2 rounded bg-brand-600" style={{ width: `${(m.openLeads / max) * 100}%` }} /></div>
                      <span>{m.openLeads} open{p.capacity ? ` of ${p.capacity}` : ''}{m.overdue ? ` · ⚠ ${m.overdue} overdue` : ''}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {isLeader && others.length > 0 && (
              <ActionForm className="card mt-3 flex flex-wrap items-end gap-2" submit="Add to project" resetOnDone action={(v) => api.put(`/projects/${p.id}/members/${v.userId}`, {})}>
                <Field label="Add a team member" className="min-w-56"><Select name="userId" required placeholder="Choose…" options={others.map((m) => ({ value: m.userId, label: `${m.name} (${label(m.role)})` }))} /></Field>
              </ActionForm>
            )}
            {editing && (
              <Modal open title="Project settings" onClose={() => setEditing(false)}>
                <ActionForm transform={projectValues} action={(v) => api.patch(`/projects/${p.id}`, v)} onDone={() => setEditing(false)}><ProjectFields project={p} team={team} /></ActionForm>
              </Modal>
            )}
          </>
        );
      }}
    </Query>
  );
}
