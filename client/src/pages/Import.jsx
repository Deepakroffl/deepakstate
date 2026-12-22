import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { fmt, label } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { Badge, Button, Empty, Field, Notice, PageHeader, Query, Select, useAction } from '../components/ui.jsx';
import { useProjects, projectOptions } from './Leads.jsx';
import { Stat } from './Dashboard.jsx';

const FIELDS = [['name', 'Name *'], ['phone', 'Phone'], ['email', 'Email'], ['location', 'Address or location'], ['project', 'Project'], ['sourcePlatform', 'Source platform'], ['receivedAt', 'Lead date/time'], ['externalLeadId', 'External lead ID'], ['landingUrl', 'Landing page / UTM URL'], ['utmSource', 'UTM source'], ['utmMedium', 'UTM medium'], ['utmCampaign', 'UTM campaign'], ['utmTerm', 'UTM term'], ['utmContent', 'UTM content']];
const ZONES = ['Asia/Kolkata', 'UTC', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York'];
const tone = { valid: 'green', invalid: 'red', duplicate: 'amber' };

function Wizard() {
  const { zone } = useSession();
  const navigate = useNavigate();
  const projects = useProjects();
  const [upload, setUpload] = useState(null);
  const [mapping, setMapping] = useState({});
  const [timezone, setTimezone] = useState(zone);
  const [defaultProjectId, setProject] = useState('');
  const [preview, setPreview] = useState(null);
  const [duplicateAction, setDup] = useState('');
  const send = useAction((file) => { const f = new FormData(); f.append('file', file); return api.post('/imports', f); }, (d) => { setUpload(d); setMapping(d.suggestedMapping); });
  const body = () => ({ mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)), timezone, defaultProjectId: defaultProjectId || null });
  const check = useAction(() => api.post(`/imports/${upload.id}/preview`, body()), setPreview);
  const commit = useAction(() => api.post(`/imports/${upload.id}/commit`, { ...body(), duplicateAction }), () => navigate(`/import/${upload.id}`));
  const changed = (fn) => (e) => { fn(e.target.value); setPreview(null); };
  const error = send.error || check.error || commit.error;

  return (
    <section className="card">
      <ol className="mb-3 flex flex-wrap gap-2 text-xs" aria-label="Steps">
        {['1. Upload', '2. Map columns', '3. Preview', '4. Import'].map((s, i) => <li key={s}><Badge tone={[!upload, upload && !preview, preview, false][i] ? 'blue' : 'grey'}>{s}</Badge></li>)}
      </ol>
      {error && <p role="alert" className="mb-2 text-sm text-red-700">{error.message}</p>}
      {!upload && (
        <div className="space-y-2">
          <Field label="CSV or XLSX file" hint="Up to 5 MB and 5,000 rows. The first row must be column headings.">
            <input type="file" className="input" accept=".csv,.xlsx" onChange={(e) => e.target.files[0] && send.mutate(e.target.files[0])} />
          </Field>
          {send.isPending && <p role="status" className="text-sm">Reading file…</p>}
          <a className="link text-sm" href="/api/v1/imports/template.csv" download>Download a sample template</a>
        </div>
      )}
      {upload && (
        <>
          <p className="mb-3 text-sm"><strong>{upload.fileName}</strong>: {upload.totalRows} rows. Unmapped columns are kept as imported fields.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FIELDS.map(([key, text]) => (
              <Field key={key} label={text} hint={mapping[key] ? `e.g. ${String(upload.sample[0]?.[mapping[key]]?.date ?? upload.sample[0]?.[mapping[key]] ?? '').slice(0, 40)}` : undefined}>
                <Select value={mapping[key] ?? ''} onChange={changed((v) => setMapping({ ...mapping, [key]: v }))} placeholder="Not mapped" options={upload.headers.map((h) => ({ value: h, label: h }))} />
              </Field>
            ))}
            <Field label="Default project" hint="Used when a row has no project."><Select value={defaultProjectId} onChange={changed(setProject)} placeholder="None" options={projectOptions(projects)} /></Field>
            <Field label="Sheet dates are in"><Select value={timezone} onChange={changed(setTimezone)} options={[...new Set([zone, ...ZONES])].map((z) => ({ value: z, label: z }))} /></Field>
          </div>
          <div className="mt-3 flex gap-2"><Button variant="primary" busy={check.isPending} onClick={() => check.mutate()}>Preview</Button><Button onClick={() => { setUpload(null); setPreview(null); }}>Choose another file</Button></div>
        </>
      )}
      {preview && (
        <div className="mt-4">
          <div className="grid grid-cols-3 gap-2"><Stat title="Valid" value={preview.counts.valid} /><Stat title="Duplicates" value={preview.counts.duplicate} /><Stat title="Invalid" value={preview.counts.invalid} /></div>
          <div className="mt-3 max-h-80 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full">
              <thead className="sticky top-0 bg-white"><tr>{['Row', 'Status', 'Name', 'Phone', 'Received', 'Source / campaign', 'Notes'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {preview.rows.map((r) => (
                  <tr key={r.rowNumber}>
                    <td className="td">{r.rowNumber}</td><td className="td"><Badge tone={tone[r.status]}>{label(r.status)}</Badge></td><td className="td">{r.name}</td><td className="td">{r.phone}</td>
                    <td className="td text-xs">{r.receivedAt ? fmt(r.receivedAt, zone) : 'Time of import'}</td><td className="td text-xs">{[r.source, r.campaign].filter(Boolean).join(' · ')}</td><td className="td text-xs">{r.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <fieldset className="mt-3 space-y-1 text-sm">
            <legend className="font-medium">When a row matches an existing lead (same phone and project)</legend>
            <label className="flex items-center gap-2"><input type="radio" name="dup" checked={duplicateAction === 'skip'} onChange={() => setDup('skip')} /> Skip the row</label>
            <label className="flex items-center gap-2"><input type="radio" name="dup" checked={duplicateAction === 'update'} onChange={() => setDup('update')} /> Update the lead and record a new touchpoint (history is kept)</label>
          </fieldset>
          <div className="mt-3"><Button variant="primary" busy={commit.isPending} disabled={!duplicateAction || preview.counts.valid + preview.counts.duplicate === 0} onClick={() => commit.mutate()}>Import {preview.counts.total} rows</Button>
            {preview.counts.invalid > 0 && <p className="mt-1 text-xs text-slate-600">Invalid rows are not imported; they are listed in the results.</p>}</div>
        </div>
      )}
    </section>
  );
}

export default function Import() {
  const { zone, isAdmin } = useSession();
  const q = useQuery({ queryKey: ['imports'], queryFn: () => api.get('/imports'), enabled: isAdmin });
  if (!isAdmin) return <Notice tone="amber">Permission denied: only owners and admins can import leads.</Notice>;
  return (
    <>
      <PageHeader title="Import leads" />
      <Wizard />
      <h2 className="mt-6 mb-2 font-semibold">Import history</h2>
      <Query q={q}>
        {({ imports }) => (imports.length ? (
          <ul className="space-y-2">
            {imports.map((i) => (
              <li key={i.id} className="card flex flex-wrap items-center justify-between gap-2 text-sm">
                <Link className="link" to={`/import/${i.id}`}>{i.fileName}</Link>
                <span>{label(i.status)} · {i.imported} imported · {i.updated} updated · {i.skipped} skipped · {i.failed} failed · {fmt(i.createdAt, zone)}</span>
              </li>
            ))}
          </ul>
        ) : <Empty title="No imports yet." />)}
      </Query>
    </>
  );
}

export function ImportResult() {
  const { id } = useParams();
  const q = useQuery({
    queryKey: ['import', id], queryFn: () => api.get(`/imports/${id}`),
    refetchInterval: (query) => (['QUEUED', 'PROCESSING'].includes(query.state.data?.status) ? 1500 : false),
  });
  return (
    <>
      <PageHeader title="Import results"><Link className="btn btn-secondary" to="/import">Back to imports</Link></PageHeader>
      <Query q={q}>
        {(j) => (
          <>
            <p className="mb-2 text-sm">{j.fileName} · <strong>{label(j.status)}</strong></p>
            {j.status === 'FAILED' && <Notice tone="red">{j.error || 'This import failed.'}</Notice>}
            {j.status === 'UPLOADED' && <Notice tone="amber">This file was uploaded but never imported. Upload it again to continue.</Notice>}
            {['QUEUED', 'PROCESSING'].includes(j.status) && <Notice>Processing {j.processed} of {j.totalRows}… The background worker must be running.</Notice>}
            {j.status === 'COMPLETED' && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><Stat title="Imported" value={j.imported} /><Stat title="Updated" value={j.updated} /><Stat title="Skipped" value={j.skipped} /><Stat title="Failed" value={j.failed} alert /></div>
            )}
            {j.rows.length > 0 && (
              <div className="card mt-3 overflow-x-auto p-0">
                <table className="w-full"><thead><tr>{['Row', 'Result', 'Detail'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-slate-100">{j.rows.map((r) => <tr key={r.rowNumber}><td className="td">{r.rowNumber}</td><td className="td">{label(r.status)}</td><td className="td">{r.message} {r.leadId && <Link className="link" to={`/leads/${r.leadId}`}>View lead</Link>}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {j.skipped + j.failed > 0 && <a className="btn btn-secondary mt-3" href={`/api/v1/imports/${j.id}/errors.csv`} download>Download skipped and failed rows</a>}
          </>
        )}
      </Query>
    </>
  );
}
