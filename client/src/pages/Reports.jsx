import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, query } from '../lib/api.js';
import { label } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { Empty, Field, Input, PageHeader, Query, Select, Notice } from '../components/ui.jsx';
import { useProjects } from './Leads.jsx';
import { Stat } from './Dashboard.jsx';

const show = (v, suffix = '%') => (v === null ? '—' : `${v}${suffix}`);

function Breakdown({ title, rows, name = (l) => l }) {
  const max = Math.max(1, ...rows.map((r) => r.leads));
  return (
    <section className="card overflow-x-auto">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-slate-500">No data.</p> : (
        <table className="w-full">
          <thead><tr>{['', 'Leads', 'Contacted', 'Qualified', 'Visits', 'Won'].map((h, i) => <th key={h || i} className="th">{h || title.replace('By ', '')}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="td min-w-40"><span className="break-all">{name(r.label)}</span><div className="mt-1 h-1.5 rounded bg-brand-600" style={{ width: `${(r.leads / max) * 100}%` }} aria-hidden="true" /></td>
                {['leads', 'contacted', 'qualified', 'visits', 'won'].map((k) => <td key={k} className="td">{r[k]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const Simple = ({ title, columns, rows }) => (
  <section className="card"><h2 className="mb-2 font-semibold">{title}</h2>
    <table className="w-full"><thead><tr>{columns.map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{rows.map((r) => <tr key={r[0]}>{r.map((v, i) => <td key={columns[i]} className="td">{v}</td>)}</tr>)}</tbody></table>
  </section>
);

export default function Reports() {
  const { isLeader } = useSession();
  const [f, setF] = useState({ projectId: '', from: '', to: '' });
  const projects = useProjects();
  const q = useQuery({ queryKey: ['summary', f], queryFn: () => api.get(`/reports/summary${query(f)}`), placeholderData: (p) => p });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <>
      <PageHeader title="Reports">{isLeader && <a className="btn btn-secondary" href={`/api/v1/reports/export.csv${query(f)}`} download>Export leads (CSV)</a>}</PageHeader>
      <div className="card mb-3 grid gap-3 sm:grid-cols-3">
        <Field label="Project"><Select value={f.projectId} onChange={set('projectId')} placeholder="All my projects" options={(projects.data?.projects ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>
        <Field label="Received from"><Input type="date" value={f.from} onChange={set('from')} /></Field>
        <Field label="Received to"><Input type="date" value={f.to} onChange={set('to')} /></Field>
      </div>
      <Query q={q}>
        {(d) => (d.totals.leads === 0 ? <Empty title="No leads in this range." /> : (
          <div className="space-y-4">
            <Notice>Contact, response, qualification and visit figures depend on what the team logs. Advertising spend is not recorded, so cost per lead, ROI and ROAS are not shown.</Notice>
            {d.truncated && <Notice tone="amber">Only the first 50,000 leads are included. Narrow the date range.</Notice>}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat title="Leads" value={d.totals.leads} />
              <Stat title="Contact rate" value={show(d.totals.contactRate)} />
              <Stat title="Qualification rate" value={show(d.totals.qualificationRate)} />
              <Stat title="Visit scheduled rate" value={show(d.totals.visitScheduledRate)} />
              <Stat title="Visits completed / scheduled" value={show(d.totals.visitCompletedRate)} />
              <Stat title="Won / Lost" value={`${d.totals.won} / ${d.totals.lost}`} />
              <Stat title="Conversion (won / all)" value={show(d.totals.conversionRate)} />
              <Stat title="Win rate (won / closed)" value={show(d.totals.winRate)} />
              <Stat title="Median first response" value={show(d.totals.medianResponseMinutes, ' min')} />
              <Stat title={`Within ${d.totals.slaMinutes} min SLA`} value={show(d.totals.slaRate)} />
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              <Breakdown title="By source" rows={d.bySource} />
              <Breakdown title="By campaign" rows={d.byCampaign} />
              <Breakdown title="By project" rows={d.byProject} />
              <Breakdown title="By stage" rows={d.byStage} name={label} />
              <Simple title="Open lead aging" columns={['Age since received', 'Open leads']} rows={d.aging.map((a) => [a.label, a.leads])} />
              <Simple title="Team workload" columns={['Person', 'Open', 'Overdue']} rows={d.workload.map((w) => [w.label, w.open, w.overdue])} />
              <Simple title="Leads by day" columns={['Date', 'Leads']} rows={d.byDay.map((a) => [a.label, a.leads])} />
            </div>
          </div>
        ))}
      </Query>
    </>
  );
}
