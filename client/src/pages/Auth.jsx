import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { label } from '../lib/format.js';
import { ActionForm, Field, Input, Notice, Loading, Button } from '../components/ui.jsx';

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

export function Login() {
  const [unverified, setUnverified] = useState('');
  return (
    <Shell title="Sign in">
      <ActionForm
        submit="Sign in" onDone={reload}
        action={async (v) => {
          try {
            return await api.post('/auth/login', v);
          } catch (e) {
            if (e.code === 'EMAIL_UNVERIFIED') setUnverified(v.email);
            throw e;
          }
        }}
      >
        <Email />
        <Field label="Password"><Input type="password" name="password" autoComplete="current-password" required /></Field>
      </ActionForm>
      {unverified && <Resend email={unverified} />}
      <p className="flex justify-between text-sm"><Link className="link" to="/signup">Create a workspace</Link><Link className="link" to="/forgot">Forgot password?</Link></p>
    </Shell>
  );
}

function Resend({ email }) {
  const [message, setMessage] = useState('');
  return message ? <Notice>{message}</Notice> : <Button small onClick={async () => setMessage((await api.post('/auth/resend-verification', { email })).message)}>Send the verification email again</Button>;
}

export function Signup() {
  const [done, setDone] = useState('');
  return (
    <Shell title="Create your workspace">
      {done ? <Notice tone="green">{done}</Notice> : (
        <ActionForm submit="Create account" action={(v) => api.post('/auth/signup', v)} onDone={(d) => setDone(d.message)}>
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

export function Verify() {
  const [token] = useState(hashToken);
  const [done, setDone] = useState('');
  return (
    <Shell title="Verify your email">
      {done ? <Notice tone="green">{done}</Notice> : token
        ? <ActionForm submit="Verify email" action={() => api.post('/auth/verify', { token })} onDone={(d) => setDone(d.message)} />
        : <Notice tone="red">This link is incomplete.</Notice>}
      <p className="text-sm"><Link className="link" to="/login">Go to sign in</Link></p>
    </Shell>
  );
}

export function Forgot() {
  const [done, setDone] = useState('');
  return (
    <Shell title="Reset your password">
      {done ? <Notice>{done}</Notice> : <ActionForm submit="Send reset link" action={(v) => api.post('/auth/forgot', v)} onDone={(d) => setDone(d.message)}><Email /></ActionForm>}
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
