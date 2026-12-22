import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { fmt } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { PageHeader, Query, Empty } from '../components/ui.jsx';
import { TaskRow } from '../components/TaskList.jsx';

export const Stat = ({ title, value, to, alert }) => {
  const body = (
    <div className={`card h-full ${alert && value ? 'border-red-300 bg-red-50' : ''}`}>
      <p className="text-xs font-medium text-slate-500 uppercase">{title}</p>
      <p className="mt-1 text-2xl font-semibold">{value ?? '—'}</p>
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
};

function Onboarding({ steps }) {
  const list = [
    ['project', 'Create a project', '/projects'],
    ['team', 'Invite your team', '/team'],
    ['leads', 'Import or add leads', '/import'],
  ];
  if (list.every(([k]) => steps[k])) return null;
  return (
    <section className="card mb-4" aria-label="Getting started">
      <h2 className="font-semibold">Get set up</h2>
      <ol className="mt-2 space-y-1.5 text-sm">
        {list.map(([key, text, to], i) => (
          <li key={key}>{steps[key] ? <span className="text-emerald-700">✓ {text}</span> : <Link className="link" to={to}>{i + 1}. {text}</Link>}</li>
        ))}
      </ol>
    </section>
  );
}

export default function Dashboard() {
  const { zone, user, role } = useSession();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get('/reports/dashboard'), refetchInterval: 60_000 });
  return (
    <>
      <PageHeader title={`Hello, ${user.name.split(' ')[0]}`} />
      <Query q={q}>
        {({ metrics: m, actionTasks, visits, untouched, onboarding }) => (
          <>
            {onboarding && <Onboarding steps={onboarding} />}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat title="Open leads" value={m.open} to="/leads?open=true" />
              <Stat title="New leads" value={m.newLeads} to="/leads?stage=NEW" />
              <Stat title="Overdue follow-ups" value={m.overdueTasks} to="/follow-ups?view=overdue" alert />
              <Stat title="Due later today" value={m.dueToday} to="/follow-ups?view=today" />
              <Stat title="Leads with overdue step" value={m.overdueLeads} to="/leads?due=overdue" alert />
              {role !== 'AGENT' && <Stat title="Unassigned" value={m.unassigned} to="/leads?assigneeId=unassigned&open=true" alert />}
              <Stat title="Worked, no next step" value={m.noNextStep} to="/leads?due=none" alert />
              <Stat title="Total leads" value={m.total} to="/leads" />
            </div>

            <h2 className="mt-6 mb-2 text-lg font-semibold">What needs action now?</h2>
            {!actionTasks.length && !untouched.length && <Empty title="Nothing is waiting.">New leads and due follow-ups appear here.</Empty>}
            {actionTasks.length > 0 && <ul className="space-y-2">{actionTasks.map((t) => <TaskRow key={t.id} task={t} />)}</ul>}
            {untouched.length > 0 && (
              <section className="card mt-3">
                <h3 className="text-sm font-semibold">New leads nobody has contacted</h3>
                <ul className="mt-2 divide-y divide-slate-100 text-sm">
                  {untouched.map((l) => (
                    <li key={l.id} className="flex flex-wrap justify-between gap-1 py-2">
                      <Link className="link" to={`/leads/${l.id}`}>{l.name}</Link>
                      <span className="text-slate-500">{l.sourcePlatform || 'Source not recorded'} · {l.assigneeName || 'Unassigned'} · added {fmt(l.createdAt, zone)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <h2 className="mt-6 mb-2 text-lg font-semibold">Upcoming site visits</h2>
            {visits.length ? <ul className="space-y-2">{visits.map((v) => <TaskRow key={v.id} task={v} />)}</ul> : <Empty title="No site visits scheduled." />}
          </>
        )}
      </Query>
    </>
  );
}
