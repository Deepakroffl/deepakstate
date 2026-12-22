import { useId, useState, cloneElement } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { label, fmt, dueState } from '../lib/format.js';

export function Button({ variant = 'secondary', small, busy, children, ...props }) {
  return (
    <button type="button" className={`btn btn-${variant} ${small ? 'btn-sm' : ''}`} {...props} disabled={props.disabled || busy}>
      {busy ? 'Working…' : children}
    </button>
  );
}

export function Field({ label: text, hint, children, className = '' }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">{text}</label>
      {cloneElement(children, { id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
export const Input = (props) => <input className="input" {...props} />;
export const Textarea = (props) => <textarea className="input" rows={3} {...props} />;
export function Select({ options, placeholder, ...props }) {
  return (
    <select className="input" {...props}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (typeof o === 'string' ? <option key={o} value={o}>{label(o)}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
    </select>
  );
}

const TONES = {
  red: 'bg-red-50 text-red-800 border-red-200', amber: 'bg-amber-50 text-amber-800 border-amber-200',
  green: 'bg-emerald-50 text-emerald-800 border-emerald-200', blue: 'bg-brand-50 text-brand-900 border-brand-100', grey: 'bg-slate-100 text-slate-700 border-slate-200',
};
export const Badge = ({ tone = 'grey', children }) => <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
export const StageBadge = ({ stage }) => <Badge tone={stage === 'WON' ? 'green' : stage === 'LOST' ? 'red' : stage === 'NEW' ? 'amber' : 'blue'}>{label(stage)}</Badge>;
// Text and symbol carry the meaning, not colour alone.
export const PriorityBadge = ({ priority }) => (priority === 'HIGH' ? <Badge tone="red">▲ High priority</Badge> : priority === 'LOW' ? <Badge>▽ Low</Badge> : null);
export function DueBadge({ at, zone, prefix = '' }) {
  const state = dueState(at);
  if (!state) return <span className="text-xs text-slate-500">No follow-up set</span>;
  const tone = { overdue: 'red', soon: 'amber', later: 'grey' }[state];
  return <Badge tone={tone}>{state === 'overdue' ? '⚠ Overdue · ' : ''}{prefix}{fmt(at, zone)}</Badge>;
}

export const Loading = ({ text = 'Loading…' }) => <div role="status" className="p-8 text-center text-sm text-slate-500">{text}</div>;
export const Empty = ({ title, children }) => (
  <div className="card border-dashed py-10 text-center">
    <p className="font-medium">{title}</p>
    {children && <div className="mt-2 text-sm text-slate-600">{children}</div>}
  </div>
);
export function ErrorState({ error, retry }) {
  if (error?.status === 403) {
    return <div role="alert" className="card text-center"><p className="font-medium">Permission denied</p><p className="mt-1 text-sm text-slate-600">{error.message}</p></div>;
  }
  return (
    <div role="alert" className="card border-red-200 bg-red-50 text-center">
      <p className="text-sm text-red-800">{error?.message || 'Something went wrong.'}</p>
      {retry && <div className="mt-3"><Button onClick={retry}>Try again</Button></div>}
    </div>
  );
}
/** Renders loading / error / permission-denied around a react-query result. */
export function Query({ q, children }) {
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  return children(q.data);
}

export const Notice = ({ tone = 'blue', children }) => <div role="status" className={`rounded-lg border px-3 py-2 text-sm ${TONES[tone]}`}>{children}</div>;

export function Modal({ title, description, open, onClose, children, wide }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-900/50" />
        <Dialog.Content className={`fixed inset-x-2 top-[4vh] z-50 mx-auto max-h-[92vh] overflow-y-auto rounded-xl bg-white p-5 shadow-xl ${wide ? 'max-w-2xl' : 'max-w-md'}`} {...(description ? {} : { 'aria-describedby': undefined })}>
          <div className="mb-3 flex items-start justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="btn btn-secondary btn-sm" aria-label="Close">✕</Dialog.Close>
          </div>
          {description && <Dialog.Description className="mb-3 text-sm text-slate-600">{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Mutation that refreshes all server data on success. */
export function useAction(fn, onSuccess) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (data, vars) => {
      await client.invalidateQueries();
      onSuccess?.(data, vars);
    },
  });
}

/** Form wrapper: collects named fields, shows the server's error, keeps input on failure. */
export function ActionForm({ action, submit = 'Save', variant = 'primary', transform, onDone, children, className = 'space-y-3', resetOnDone }) {
  const m = useAction(action, onDone);
  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const values = Object.fromEntries(new FormData(form));
        m.mutate(transform ? transform(values) : values, { onSuccess: () => resetOnDone && form.reset() });
      }}
    >
      {children}
      {m.isError && <p role="alert" className="text-sm text-red-700">{m.error.message}</p>}
      <Button type="submit" variant={variant} busy={m.isPending}>{submit}</Button>
    </form>
  );
}

export function Confirm({ trigger, title, message, confirm = 'Confirm', action, variant = 'danger', small = true }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} small={small} onClick={() => setOpen(true)}>{trigger}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={title} description={message}>
        {open && <ActionForm action={action} submit={confirm} onDone={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

export const PageHeader = ({ title, children }) => (
  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
    <h1 className="text-xl font-semibold">{title}</h1>
    <div className="flex flex-wrap gap-2">{children}</div>
  </div>
);
export const Pager = ({ page, pageSize, total, onPage }) => total > pageSize && (
  <div className="mt-3 flex items-center justify-between text-sm">
    <Button small disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
    <span>Page {page} of {Math.ceil(total / pageSize)} · {total} total</span>
    <Button small disabled={page * pageSize >= total} onClick={() => onPage(page + 1)}>Next</Button>
  </div>
);

export function CopyLink({ url, note }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false); // the link stays selectable in the box
    }
  };
  return (
    <div className="space-y-1">
      <p className="text-sm text-slate-600">{note}</p>
      <div className="flex gap-2">
        <input className="input min-w-0 flex-1" aria-label="Link to share" readOnly value={url} onFocus={(e) => e.target.select()} />
        <Button onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </div>
  );
}
