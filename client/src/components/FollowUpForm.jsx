import { useState } from 'react';
import { Button, Field, Input, Select, Textarea } from './ui.jsx';
import { TASK_TYPES, PRIORITIES, quickTimes, toInput, fromInput } from '../lib/format.js';
import { useSession } from '../lib/session.js';

export const followUpValues = (v, zone, prefix = '') => ({
  type: v[`${prefix}type`], dueAt: fromInput(v[`${prefix}dueAt`], zone), priority: v[`${prefix}priority`] || undefined,
  notes: v[`${prefix}notes`] || undefined, assigneeId: v[`${prefix}assigneeId`] || undefined,
});

/** Fields only; wrap in an ActionForm. Quick options fill the time box so the user can confirm or edit. */
export function FollowUpFields({ prefix = '', initial, assignable = [] }) {
  const { zone, isLeader } = useSession();
  const [type, setType] = useState(initial?.type ?? 'CALL');
  const [dueAt, setDueAt] = useState(initial ? toInput(initial.dueAt, zone) : quickTimes(zone).at(-1).value);
  const [priority, setPriority] = useState(initial?.priority ?? '');
  return (
    <>
      <Field label="Task type"><Select name={`${prefix}type`} options={TASK_TYPES} value={type} onChange={(e) => setType(e.target.value)} /></Field>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Quick times">
        {quickTimes(zone).map((q) => <Button key={q.label} small aria-pressed={dueAt === q.value} onClick={() => setDueAt(q.value)}>{q.label}</Button>)}
      </div>
      <Field label="Due date and time" hint={`Workspace time (${zone}).`}>
        <Input type="datetime-local" name={`${prefix}dueAt`} required value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
      </Field>
      <Field label="Priority">
        <Select name={`${prefix}priority`} value={priority} onChange={(e) => setPriority(e.target.value)} placeholder={type === 'SITE_VISIT' ? 'High (default for site visits)' : 'Medium (default)'} options={PRIORITIES} />
      </Field>
      {isLeader && assignable.length > 0 && (
        <Field label="Assigned to">
          <Select name={`${prefix}assigneeId`} defaultValue={initial?.assigneeId ?? ''} placeholder="Lead owner" options={assignable.map((a) => ({ value: a.userId, label: a.name }))} />
        </Field>
      )}
      <Field label="Notes or instructions"><Textarea name={`${prefix}notes`} defaultValue={initial?.notes ?? ''} maxLength={2000} /></Field>
    </>
  );
}
