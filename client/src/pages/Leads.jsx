import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, query } from '../lib/api.js';
import { label, STAGES, PRIORITIES, fmt } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { ActionForm, Button, DueBadge, Empty, Field, Input, Modal, PageHeader, Pager, PriorityBadge, Query, Select, StageBadge } from '../components/ui.jsx';

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api.get('/projects') });
export const useTeam = () => useQuery({ queryKey: ['team'], queryFn: () => api.get('/team') });
export const projectOptions = (q) => (q.data?.projects ?? []).filter((p) => p.status !== 'ARCHIVED').map((p) => ({ value: p.id, label: p.name }));

function NewLead({ onClose }) {
  const navigate = useNavigate();
  const projects = useProjects();
  const [duplicate, setDuplicate] = useState(null);
  const [update, setUpdate] = useState(false);
  return (
    <Modal open wide title="Add a lead" onClose={onClose}>
      <ActionForm
        submit={update ? 'Update the existing lead' : 'Add lead'}
        onDone={(d) => navigate(`/leads/${d.id}`)}
        action={async (v) => {
          try {
            return await api.post('/leads', { ...v, onDuplicate: update ? 'update' : 'error' });
          } catch (e) {
            if (e.code === 'DUPLICATE_LEAD') setDuplicate(e.details.leadId);
            throw e;
          }
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Project"><Select name="projectId" required placeholder="Choose a project" options={projectOptions(projects)} /></Field>
          <Field label="Name"><Input name="name" required /></Field>
          <Field label="Phone" hint="Indian numbers need no country code."><Input name="phone" type="tel" /></Field>
          <Field label="Email"><Input name="email" type="email" /></Field>
          <Field label="Address or location"><Input name="location" /></Field>
          <Field label="Source platform"><Input name="sourcePlatform" placeholder="Walk-in, Meta, Google…" /></Field>
          <Field label="Landing page or UTM URL" className="sm:col-span-2"><Input name="landingUrl" /></Field>
          <Field label="Priority"><Select name="priority" defaultValue="MEDIUM" options={PRIORITIES} /></Field>
        </div>
        {duplicate && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <Link className="link" to={`/leads/${duplicate}`}>View the existing lead</Link>
            <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} /> Record this as a repeat inquiry on that lead</label>
          </div>
        )}
      </ActionForm>
    </Modal>
  );
}

function BulkBar({ ids, clear }) {
  const team = useTeam();
  const [action, setAction] = useState('assign');
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const options = action === 'assign'
    ? [{ value: 'none', label: 'Unassigned' }, ...(team.data?.members ?? []).filter((m) => m.active).map((m) => ({ value: m.userId, label: m.name }))]
    : action === 'stage' ? STAGES : PRIORITIES;
  const payload = () => ({
    action, ids,
    ...(action === 'assign' ? { assigneeId: value === 'none' ? null : value } : action === 'stage' ? { stage: value, lostReason: reason || undefined } : { priority: value }),
  });
  return (
    <div className="card mb-3 flex flex-wrap items-center gap-2">
      <strong className="text-sm">{ids.length} selected</strong>
      <div><Select aria-label="Bulk action" value={action} onChange={(e) => { setAction(e.target.value); setValue(''); }} options={[{ value: 'assign', label: 'Assign to' }, { value: 'stage', label: 'Set stage' }, { value: 'priority', label: 'Set priority' }]} /></div>
      <div><Select aria-label="Bulk value" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Choose…" options={options} /></div>
      {action === 'stage' && value === 'LOST' && <div><Input aria-label="Lost reason" placeholder="Lost reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>}
      <Button variant="primary" small disabled={!value} onClick={() => setOpen(true)}>Apply</Button>
      <Button small onClick={clear}>Clear</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Confirm bulk change" description={`This changes ${ids.length} lead(s).`}>
        {open && <ActionForm submit="Apply change" action={() => api.post('/leads/bulk', payload())} onDone={() => { setOpen(false); clear(); }} />}
      </Modal>
    </div>
  );
}

export default function Leads() {
  const { zone, isLeader, isAdmin } = useSession();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState([]);
  const filters = Object.fromEntries(params);
  const set = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: true });
    setSelected([]);
  };
  const q = useQuery({ queryKey: ['leads', filters], queryFn: () => api.get(`/leads${query(filters)}`), placeholderData: (p) => p });
  const options = useQuery({ queryKey: ['lead-filters'], queryFn: () => api.get('/leads/filters') });
  const projects = useProjects();
  const team = useTeam();
  const filter = (name, text, opts) => (
    <Field label={text}><Select value={filters[name] ?? ''} onChange={(e) => set(name, e.target.value)} placeholder="All" options={opts} /></Field>
  );
  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const active = Object.keys(filters).filter((k) => !['page', 'q', 'sort', 'order'].includes(k)).length;

  return (
    <>
      <PageHeader title="Leads">
        {isLeader && <a className="btn btn-secondary" href={`/api/v1/reports/export.csv${query(filters)}`} download>Export CSV</a>}
        {isAdmin && <Link className="btn btn-secondary" to="/import">Import</Link>}
        {isLeader && <Button variant="primary" onClick={() => setAdding(true)}>Add lead</Button>}
      </PageHeader>
      {adding && <NewLead onClose={() => setAdding(false)} />}
      <form className="mb-2 flex gap-2" role="search" onSubmit={(e) => { e.preventDefault(); set('q', new FormData(e.currentTarget).get('q')); }}>
        <input className="input" name="q" aria-label="Search leads" placeholder="Search name, phone, email, location" defaultValue={filters.q ?? ''} />
        <Button type="submit">Search</Button>
      </form>
      <details className="card mb-3" open={active > 0}>
        <summary className="cursor-pointer text-sm font-medium">Filters and sorting{active ? ` (${active} active)` : ''}</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {filter('projectId', 'Project', (projects.data?.projects ?? []).map((p) => ({ value: p.id, label: p.name })))}
          {isLeader && filter('assigneeId', 'Assignee', [{ value: 'unassigned', label: 'Unassigned' }, ...(team.data?.members ?? []).map((m) => ({ value: m.userId, label: m.name }))])}
          {filter('stage', 'Stage', STAGES)}
          {filter('source', 'Source', (options.data?.sources ?? []).map((s) => ({ value: s, label: s })))}
          {filter('campaign', 'Campaign', (options.data?.campaigns ?? []).map((s) => ({ value: s, label: s })))}
          {filter('priority', 'Priority', PRIORITIES)}
          {filter('due', 'Follow-up', [{ value: 'overdue', label: 'Overdue' }, { value: 'today', label: 'Due today' }, { value: 'upcoming', label: 'Upcoming' }, { value: 'none', label: 'None scheduled' }])}
          <Field label="Received from"><Input type="date" value={filters.from ?? ''} onChange={(e) => set('from', e.target.value)} /></Field>
          <Field label="Received to"><Input type="date" value={filters.to ?? ''} onChange={(e) => set('to', e.target.value)} /></Field>
          <Field label="Sort by"><Select value={filters.sort ?? 'createdAt'} onChange={(e) => set('sort', e.target.value)} options={[{ value: 'createdAt', label: 'Date added' }, { value: 'sourceReceivedAt', label: 'Date received' }, { value: 'nextFollowUpAt', label: 'Next follow-up' }, { value: 'name', label: 'Name' }, { value: 'stage', label: 'Stage' }, { value: 'priority', label: 'Priority' }]} /></Field>
          <Field label="Order"><Select value={filters.order ?? 'desc'} onChange={(e) => set('order', e.target.value)} options={[{ value: 'desc', label: 'Descending' }, { value: 'asc', label: 'Ascending' }]} /></Field>
          <Field label="Archived"><Select value={filters.archived ?? ''} onChange={(e) => set('archived', e.target.value)} placeholder="Hide archived" options={[{ value: 'true', label: 'Show archived only' }]} /></Field>
        </div>
        {active > 0 && <div className="mt-2"><Button small onClick={() => { setParams({}); setSelected([]); }}>Clear filters</Button></div>}
      </details>
      {selected.length > 0 && <BulkBar ids={selected} clear={() => setSelected([])} />}
      <Query q={q}>
        {(data) => (data.leads.length === 0 ? (
          <Empty title="No leads match.">{isLeader ? 'Add a lead or import a spreadsheet.' : 'Leads assigned to you appear here.'}</Empty>
        ) : (
          <>
            {/* Cards on small screens, table from medium up */}
            <ul className="space-y-2 md:hidden">
              {data.leads.map((l) => (
                <li key={l.id} className="card">
                  <div className="flex items-start justify-between gap-2"><Link className="link" to={`/leads/${l.id}`}>{l.name}</Link><StageBadge stage={l.stage} /></div>
                  <p className="text-sm text-slate-600">{l.projectName} · {l.sourcePlatform || 'No source'} · {l.assigneeName || 'Unassigned'}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5"><DueBadge at={l.nextFollowUpAt} zone={zone} /><PriorityBadge priority={l.priority} />
                    {l.phone && <a className="btn btn-secondary btn-sm ml-auto" href={`tel:${l.phone}`}>Call</a>}</div>
                </li>
              ))}
            </ul>
            <div className="card hidden overflow-x-auto p-0 md:block">
              <table className="w-full">
                <thead className="border-b border-slate-200">
                  <tr>
                    {isLeader && <th className="th"><input type="checkbox" aria-label="Select all on this page" checked={data.leads.every((l) => selected.includes(l.id))} onChange={(e) => setSelected(e.target.checked ? data.leads.map((l) => l.id) : [])} /></th>}
                    {['Lead', 'Project / source', 'Stage', 'Assignee', 'Next follow-up', 'Received'].map((h) => <th key={h} className="th">{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.leads.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50">
                      {isLeader && <td className="td"><input type="checkbox" aria-label={`Select ${l.name}`} checked={selected.includes(l.id)} onChange={() => toggle(l.id)} /></td>}
                      <td className="td"><Link className="link" to={`/leads/${l.id}`}>{l.name}</Link><div className="text-xs text-slate-500">{l.phone || l.email || l.phoneRaw}</div><PriorityBadge priority={l.priority} /></td>
                      <td className="td">{l.projectName}<div className="text-xs text-slate-500">{l.sourcePlatform || '—'}{l.utmCampaign ? ` · ${l.utmCampaign}` : ''}</div></td>
                      <td className="td"><StageBadge stage={l.stage} /></td>
                      <td className="td">{l.assigneeName || <span className="font-medium text-amber-700">Unassigned</span>}</td>
                      <td className="td"><DueBadge at={l.nextFollowUpAt} zone={zone} /></td>
                      <td className="td text-xs text-slate-600">{fmt(l.sourceReceivedAt, zone)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(p) => set('page', String(p))} />
            <p className="sr-only" aria-live="polite">{data.total} leads</p>
          </>
        ))}
      </Query>
      <p className="mt-2 text-xs text-slate-500">Stages: {STAGES.map(label).join(' → ')}</p>
    </>
  );
}
