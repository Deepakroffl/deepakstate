import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { label } from '../lib/format.js';
import { ActionForm, Field, Input, Notice, Loading } from '../components/ui.jsx';

const Shell = ({ title, children }) => (
  <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center p-4">
    <div className="mb-4 flex items-center justify-center gap-2 text-2xl font-bold text-brand-700"><img src="/favicon.svg" alt="" className="h-8 w-8" /> DeepakState</div>
    <div className="card space-y-3 p-6"><h1 className="text-lg font-semibold">{title}</h1>{children}</div>
  </main>
);
const hashToken = () => new URLSearchParams(window.location.hash.slice(1)).get('token') || '';
const Email = () => <Field label="Email"><Input type="email" name="email" autoComplete="email" required /></Field>;
const NewPassword = () => <Field label="Password" hint="At least 10 characters."><Input type="password" name="password" autoComplete="new-password" minLength={10} required /></Field>;
const reload = () => window.location.assign('/');

function useSignupOpen() {
  const [open, setOpen] = useState(null);
  useEffect(() => { api.get('/auth/signup-open').then((d) => setOpen(d.open)).catch(() => setOpen(false)); }, []);
  return open;
}

export function Login() {
  const open = useSignupOpen();
  return (
    <Shell title="Sign in">
      <ActionForm submit="Sign in" onDone={reload} action={(v) => api.post('/auth/login', v)}>
        <Email />
        <Field label="Password"><Input type="password" name="password" autoComplete="current-password" required /></Field>
      </ActionForm>
      {open && <p className="text-sm"><Link className="link" to="/signup">Create a workspace</Link></p>}
      <p className="text-sm text-slate-600">Forgot your password? Ask your workspace owner or admin for a reset link.</p>
    </Shell>
  );
}

export function Signup() {
  const open = useSignupOpen();
  return (
    <Shell title="Create your workspace">
      {open === null && <Loading />}
      {open === false && <Notice tone="amber">Sign-up is closed. Ask your workspace owner for an invitation.</Notice>}
      {open && (
        <ActionForm submit="Create account" action={(v) => api.post('/auth/signup', v)} onDone={reload}>
          <Field label="Your name"><Input name="name" autoComplete="name" required minLength={2} /></Field>
          <Field label="Company or team name"><Input name="workspaceName" required minLength={2} /></Field>
          <Email />
          <NewPassword />
        </ActionForm>
      )}
      <p className="text-sm"><Link className="link" to="/login">Back to sign in</Link></p>
    </Shell>
  );
}

export function Reset() {
  const [token] = useState(hashToken);
  const [done, setDone] = useState('');
  return (
    <Shell title="Choose a new password">
      {done ? <Notice tone="green">{done}</Notice> : <ActionForm submit="Change password" action={(v) => api.post('/auth/reset', { token, ...v })} onDone={(d) => setDone(d.message)}><NewPassword /></ActionForm>}
      <p className="text-sm"><Link className="link" to="/login">Go to sign in</Link></p>
    </Shell>
  );
}

export function Invite() {
  const [token] = useState(hashToken);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.post('/auth/invite-info', { token }).then(setInfo).catch((e) => setError(e.message)); }, [token]);
  return (
    <Shell title="Accept invitation">
      {error && <Notice tone="red">{error}</Notice>}
      {!error && !info && <Loading />}
      {info && (
        <>
          <p className="text-sm">Join <strong>{info.workspaceName}</strong> as {label(info.role)} with {info.email}.</p>
          <ActionForm submit="Join workspace" onDone={reload} action={(v) => api.post('/auth/accept-invite', { token, ...v })}>
            {!info.hasAccount && <Field label="Your name"><Input name="name" required minLength={2} /></Field>}
            {info.hasAccount ? <Field label="Your existing password"><Input type="password" name="password" required /></Field> : <NewPassword />}
          </ActionForm>
        </>
      )}
    </Shell>
  );
}
