import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { fmt, label, STAGES, PRIORITIES, waLink } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { ActionForm, Badge, Button, Confirm, DueBadge, Field, Input, Modal, PriorityBadge, Query, Select, StageBadge, Textarea, Empty } from '../components/ui.jsx';
import { FollowUpFields, followUpValues } from '../components/FollowUpForm.jsx';
import { TaskRow } from '../components/TaskList.jsx';
import { useProjects, projectOptions } from './Leads.jsx';

function describe(a, names, zone) {
  const d = a.data;
  const who = (id) => (id ? names[id] ?? 'Former member' : 'Unassigned');
  switch (a.type) {
    case 'CREATED': return `Lead added (${d.via})${d.source ? ` from ${d.source}` : ''}`;
    case 'NOTE': return d.text;
    case 'CONTACT_ATTEMPT': return `${label(d.channel)}: ${label(d.outcome)}${d.note ? ` — ${d.note}` : ''}`;
    case 'STAGE_CHANGE': return `Stage: ${label(d.from)} → ${label(d.to)}${d.lostReason ? ` (${d.lostReason})` : ''}`;
    case 'ASSIGNMENT': return `Assigned: ${who(d.from)} → ${who(d.to)} · ${d.reason}`;
    case 'TOUCHPOINT': return `Repeat inquiry (${d.via})${d.source ? ` from ${d.source}` : ''}${d.campaign ? ` · ${d.campaign}` : ''}${Object.keys(d.changes || {}).length ? ` · updated ${Object.entries(d.changes).map(([k, v]) => `${k.replace('custom:', '')} (was ${v.from || 'empty'})`).join(', ')}` : ''}`;
    case 'UPDATED': return `Details edited: ${d.fields.join(', ') || 'no change'}`;
    case 'FOLLOWUP_SCHEDULED': return `${label(d.taskType)} scheduled for ${fmt(d.dueAt, zone)}${d.notes ? ` — ${d.notes}` : ''}`;
    case 'FOLLOWUP_UPDATED': return `${label(d.taskType)} moved: ${fmt(d.fromDueAt, zone)} → ${fmt(d.dueAt, zone)}`;
    case 'FOLLOWUP_COMPLETED': return `${label(d.taskType)} completed: ${d.outcome}`;
    case 'FOLLOWUP_CANCELLED': return `${label(d.taskType)} cancelled${d.why || d.outcome ? `: ${d.why || d.outcome}` : ''}`;
    default: return label(a.type);
  }
}

const Info = ({ term, children }) => <div><dt className="text-xs text-slate-500">{term}</dt><dd className="text-sm break-words">{children || '—'}</dd></div>;

function StageDialog({ lead, onClose }) {
  const [stage, setStage] = useState(lead.stage);
  return (
    <Modal open title="Update stage" onClose={onClose}>
      <ActionForm onDone={onClose} action={(v) => api.post(`/leads/${lead.id}/stage`, v)}>
        <Field label="Stage"><Select name="stage" value={stage} onChange={(e) => setStage(e.target.value)} options={STAGES} /></Field>
        {stage === 'VISIT_SCHEDULED' && <p className="text-sm text-slate-600">Changing the stage does not set reminders. Use “Schedule follow-up” with type Site visit.</p>}
        {stage === 'LOST' && <Field label="Lost reason (required)"><Textarea name="lostReason" required maxLength={500} /></Field>}
      </ActionForm>
    </Modal>
  );
}

function EditDialog({ lead, onClose }) {
  const { isLeader } = useSession();
  const projects = useProjects();
  return (
    <Modal open wide title="Edit lead" onClose={onClose}>
      <ActionForm
        onDone={onClose}
        action={(v) => api.patch(`/leads/${lead.id}`, v)}
        transform={(v) => { const out = { ...v }; if (out.phone === (lead.phone ?? lead.phoneRaw ?? '')) delete out.phone; return out; }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input name="name" defaultValue={lead.name} required /></Field>
          <Field label="Phone"><Input name="phone" defaultValue={lead.phone ?? lead.phoneRaw ?? ''} /></Field>
          <Field label="Email"><Input name="email" type="email" defaultValue={lead.email ?? ''} /></Field>
          <Field label="Location"><Input name="location" defaultValue={lead.location ?? ''} /></Field>
          <Field label="Priority"><Select name="priority" defaultValue={lead.priority} options={PRIORITIES} /></Field>
          {isLeader && <Field label="Source platform"><Input name="sourcePlatform" defaultValue={lead.sourcePlatform ?? ''} /></Field>}
          {isLeader && projects.data && <Field label="Project"><Select name="projectId" defaultValue={lead.projectId} options={projectOptions(projects)} /></Field>}
        </div>
      </ActionForm>
    </Modal>
  );
}

export default function LeadDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { zone, isLeader, isAdmin } = useSession();
  const [dialog, setDialog] = useState(null);
  const q = useQuery({ queryKey: ['lead', id], queryFn: () => api.get(`/leads/${id}`) });
  const close = () => setDialog(null);
  return (
    <Query q={q}>
      {(lead) => {
        const open = lead.followUps.filter((f) => f.status === 'SCHEDULED').reverse();
        const closed = !['WON', 'LOST'].includes(lead.stage) && !lead.archivedAt;
        return (
          <>
            <div className="card">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-semibold">{lead.name}</h1>
                <StageBadge stage={lead.stage} /><PriorityBadge priority={lead.priority} />
                {lead.archivedAt && <Badge tone="amber">Archived</Badge>}
              </div>
              <p className="mt-1 text-sm text-slate-600">{lead.projectName} · {lead.assigneeName || 'Unassigned'} · {lead.phone || lead.phoneRaw || lead.email}</p>
              <div className="mt-2 flex flex-wrap gap-2 text-sm">
                <DueBadge at={lead.nextFollowUpAt} zone={zone} prefix="Next: " />
                {lead.nextVisitAt && <Badge tone="red">🏠 Site visit {fmt(lead.nextVisitAt, zone)}</Badge>}
              </div>
              {/* Primary actions stay within reach */}
              <div className="mt-3 flex flex-wrap gap-2">
                {lead.phone && <a className="btn btn-primary" href={`tel:${lead.phone}`}>Call</a>}
                {lead.phone && <a className="btn btn-secondary" href={waLink(lead.phone)} target="_blank" rel="noreferrer">WhatsApp</a>}
                <Button onClick={() => setDialog('contact')}>Log contact</Button>
                <Button onClick={() => setDialog('note')}>Add note</Button>
                <Button onClick={() => setDialog('stage')}>Update stage</Button>
                {closed && <Button onClick={() => setDialog('followup')}>Schedule follow-up</Button>}
              </div>
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_20rem]">
              <div className="space-y-4">
                <section>
                  <h2 className="mb-2 font-semibold">Scheduled follow-ups</h2>
                  {open.length ? <ul className="space-y-2">{open.map((f) => <TaskRow key={f.id} showLead={false} task={{ ...f, assigneeName: lead.names[f.assigneeId] }} />)}</ul> : <Empty title="No follow-up scheduled.">{closed ? 'Schedule one so this lead is not forgotten.' : ''}</Empty>}
                </section>
                <section className="card">
                  <h2 className="font-semibold">Timeline</h2>
                  <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
                    {lead.activities.map((a) => (
                      <li key={a.id}>
                        <p className="text-sm break-words whitespace-pre-wrap">{a.type === 'NOTE' ? '📝 ' : ''}{describe(a, lead.names, zone)}</p>
                        <p className="text-xs text-slate-500">{a.actorName} · {fmt(a.createdAt, zone)}</p>
                      </li>
                    ))}
                  </ol>
                </section>
              </div>

              <aside className="space-y-4">
                <section className="card">
                  <div className="flex items-center justify-between"><h2 className="font-semibold">Details</h2><Button small onClick={() => setDialog('edit')}>Edit</Button></div>
                  <dl className="mt-2 space-y-2">
                    <Info term="Phone">{lead.phone}{lead.phoneRaw && lead.phoneRaw !== lead.phone ? ` (as received: ${lead.phoneRaw})` : ''}</Info>
                    <Info term="Email">{lead.email && <a className="link" href={`mailto:${lead.email}`}>{lead.email}</a>}</Info>
                    <Info term="Location">{lead.location}</Info>
                    <Info term="Received from source">{fmt(lead.sourceReceivedAt, zone)}{lead.sourceDateRaw ? ` (sheet: ${lead.sourceDateRaw})` : ''}</Info>
                    <Info term="Added to DeepakState">{fmt(lead.createdAt, zone)}</Info>
                    <Info term="Last contact">{lead.lastContactAt && fmt(lead.lastContactAt, zone)}</Info>
                    {lead.lostReason && <Info term="Lost reason">{lead.lostReason}</Info>}
                  </dl>
                  {isLeader && (
                    <div className="mt-3">
                      <Field label="Assigned to">
                        <Select value={lead.assigneeId ?? ''} onChange={(e) => setDialog({ assign: e.target.value })} placeholder="Unassigned" options={lead.assignable.map((a) => ({ value: a.userId, label: a.name }))} />
                      </Field>
                    </div>
                  )}
                </section>
                <section className="card">
                  <h2 className="font-semibold">Attribution</h2>
                  <ul className="mt-2 space-y-3">
                    {lead.touchpoints.map((t) => (
                      <li key={t.id} className="text-sm">
                        <Badge tone={t.isFirst ? 'green' : 'grey'}>{t.isFirst ? 'First touch' : 'Later touch'}</Badge>
                        <p className="mt-1">{t.sourcePlatform || 'Source not recorded'} · {fmt(t.occurredAt, zone)}</p>
                        <p className="text-xs break-words text-slate-600">
                          {[['source', t.utmSource], ['medium', t.utmMedium], ['campaign', t.utmCampaign], ['term', t.utmTerm], ['content', t.utmContent]].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                        </p>
                        {t.landingUrl && <p className="text-xs break-all text-slate-500">{t.landingUrl}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
                {Object.keys(lead.customFields).length > 0 && (
                  <section className="card"><h2 className="font-semibold">Imported fields</h2>
                    <dl className="mt-2 space-y-2">{Object.entries(lead.customFields).map(([k, v]) => <Info key={k} term={k}>{String(v)}</Info>)}</dl>
                  </section>
                )}
                {isLeader && (
                  <div className="flex flex-wrap gap-2">
                    <Confirm trigger={lead.archivedAt ? 'Restore lead' : 'Archive lead'} title={lead.archivedAt ? 'Restore this lead?' : 'Archive this lead?'} message={lead.archivedAt ? 'It returns to the lead list.' : 'Open follow-ups are cancelled. History is kept.'} action={() => api.post(`/leads/${lead.id}/archive`, { archived: !lead.archivedAt })} />
                    {isAdmin && lead.archivedAt && <Confirm trigger="Erase permanently" title="Erase this lead permanently?" message="Removes the lead, its history and imported copies. This cannot be undone." confirm="Erase" action={async () => { await api.del(`/leads/${lead.id}`); navigate('/leads'); }} />}
                  </div>
                )}
              </aside>
            </div>

            {dialog === 'contact' && (
              <Modal open title="Log a contact attempt" onClose={close}>
                <ActionForm onDone={close} action={(v) => api.post(`/leads/${id}/contact-attempts`, { ...v, note: v.note || undefined })}>
                  <Field label="Channel"><Select name="channel" options={['CALL', 'WHATSAPP', 'EMAIL', 'SMS', 'IN_PERSON']} /></Field>
                  <Field label="Outcome"><Select name="outcome" options={['CONNECTED', 'NO_ANSWER', 'BUSY', 'WRONG_NUMBER', 'SENT']} /></Field>
                  <Field label="Note"><Textarea name="note" maxLength={2000} /></Field>
                </ActionForm>
              </Modal>
            )}
            {dialog === 'note' && <Modal open title="Add a note" onClose={close}><ActionForm onDone={close} action={(v) => api.post(`/leads/${id}/notes`, v)}><Field label="Note"><Textarea name="text" required rows={5} maxLength={5000} autoFocus /></Field></ActionForm></Modal>}
            {dialog === 'stage' && <StageDialog lead={lead} onClose={close} />}
            {dialog === 'edit' && <EditDialog lead={lead} onClose={close} />}
            {dialog === 'followup' && (
              <Modal open title="Schedule a follow-up" onClose={close}>
                <ActionForm submit="Schedule" onDone={close} action={(v) => api.post(`/leads/${id}/follow-ups`, followUpValues(v, zone))}>
                  <FollowUpFields assignable={lead.assignable} />
                </ActionForm>
              </Modal>
            )}
            {dialog?.assign !== undefined && (
              <Modal open title="Reassign this lead?" description={`New owner: ${lead.assignable.find((a) => a.userId === dialog.assign)?.name ?? 'Unassigned'}. Open follow-ups move with the lead.`} onClose={close}>
                <ActionForm submit="Reassign" onDone={close} action={() => api.post(`/leads/${id}/assign`, { assigneeId: dialog.assign || null })} />
              </Modal>
            )}
          </>
        );
      }}
    </Query>
  );
}
