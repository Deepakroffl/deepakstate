import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { fmt, label, fromInput } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { ActionForm, Badge, Button, Confirm, DueBadge, Field, Modal, PriorityBadge, Textarea } from './ui.jsx';
import { FollowUpFields, followUpValues } from './FollowUpForm.jsx';

function CompleteDialog({ task, onClose }) {
  const { zone } = useSession();
  const [withNext, setWithNext] = useState(false);
  return (
    <Modal open title={`Complete ${label(task.type).toLowerCase()}`} onClose={onClose}>
      <ActionForm
        submit="Mark completed" onDone={onClose}
        action={(v) => api.post(`/follow-ups/${task.id}/complete`, { outcome: v.outcome, next: withNext ? followUpValues({ ...v, next_dueAt: v.next_dueAt }, zone, 'next_') : undefined })}
      >
        <Field label="What happened?"><Textarea name="outcome" required maxLength={2000} autoFocus /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={withNext} onChange={(e) => setWithNext(e.target.checked)} /> Schedule the next follow-up</label>
        {withNext && <div className="space-y-3 rounded-lg border border-slate-200 p-3"><FollowUpFields prefix="next_" /></div>}
      </ActionForm>
    </Modal>
  );
}

export function TaskActions({ task }) {
  const { zone } = useSession();
  const [mode, setMode] = useState(null);
  const close = () => setMode(null);
  if (task.status !== 'SCHEDULED') return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button small variant="primary" onClick={() => setMode('complete')}>Complete</Button>
      <Button small onClick={() => setMode('edit')}>Reschedule</Button>
      <Confirm trigger="Cancel task" title="Cancel this follow-up?" message="Its reminders will not be sent." confirm="Cancel the task" action={() => api.post(`/follow-ups/${task.id}/cancel`)} />
      {mode === 'complete' && <CompleteDialog task={task} onClose={close} />}
      {mode === 'edit' && (
        <Modal open title="Reschedule follow-up" onClose={close}>
          <ActionForm onDone={close} action={(v) => api.patch(`/follow-ups/${task.id}`, { type: v.type, dueAt: fromInput(v.dueAt, zone), priority: v.priority || undefined, notes: v.notes })}>
            <FollowUpFields initial={task} />
          </ActionForm>
        </Modal>
      )}
    </div>
  );
}

export function TaskRow({ task, showLead = true }) {
  const { zone } = useSession();
  return (
    <li className={`card flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${task.type === 'SITE_VISIT' && task.status === 'SCHEDULED' ? 'border-l-4 border-l-red-600' : ''}`}>
      <div className="min-w-0">
        <p className="font-medium">
          {task.type === 'SITE_VISIT' ? '🏠 ' : ''}{label(task.type)}
          {showLead && task.lead && <> · <Link className="link" to={`/leads/${task.leadId}`}>{task.lead.name}</Link></>}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
          {task.status === 'SCHEDULED' ? <DueBadge at={task.dueAt} zone={zone} /> : <Badge tone={task.status === 'COMPLETED' ? 'green' : 'grey'}>{label(task.status)} · {fmt(task.completedAt || task.dueAt, zone)}</Badge>}
          <PriorityBadge priority={task.priority} />
          {task.assigneeName && <span>{task.assigneeName}</span>}
        </div>
        {(task.outcome || task.notes) && <p className="mt-1 text-sm break-words text-slate-600">{task.outcome || task.notes}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {showLead && task.lead?.phone && <a className="btn btn-secondary btn-sm" href={`tel:${task.lead.phone}`}>Call</a>}
        <TaskActions task={task} />
      </div>
    </li>
  );
}
