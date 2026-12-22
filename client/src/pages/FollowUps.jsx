import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, query } from '../lib/api.js';
import { useSession } from '../lib/session.js';
import { Empty, Field, PageHeader, Query, Select } from '../components/ui.jsx';
import { TaskRow } from '../components/TaskList.jsx';
import { useTeam } from './Leads.jsx';

const VIEWS = [['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['visits', 'Site visits'], ['completed', 'Done']];

export default function FollowUps() {
  const { isLeader } = useSession();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') || 'today';
  const assigneeId = params.get('assigneeId') || '';
  const team = useTeam();
  const q = useQuery({ queryKey: ['follow-ups', view, assigneeId], queryFn: () => api.get(`/follow-ups${query({ view, assigneeId })}`), refetchInterval: 60_000 });
  return (
    <>
      <PageHeader title="Follow-ups" />
      <nav className="mb-3 flex flex-wrap gap-2" aria-label="Agenda views">
        {VIEWS.map(([key, text]) => (
          <button key={key} type="button" aria-current={view === key ? 'page' : undefined} className={`btn ${view === key ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setParams({ view: key, ...(assigneeId && { assigneeId }) })}>
            {text}{q.data?.counts[key] !== undefined ? ` (${q.data.counts[key]})` : ''}
          </button>
        ))}
      </nav>
      {isLeader && (
        <Field label="Team member" className="mb-3 max-w-xs">
          <Select value={assigneeId} onChange={(e) => setParams({ view, ...(e.target.value && { assigneeId: e.target.value }) })} placeholder="Everyone I can see" options={(team.data?.members ?? []).map((m) => ({ value: m.userId, label: m.name }))} />
        </Field>
      )}
      <Query q={q}>
        {(data) => (data.followUps.length ? <ul className="space-y-2">{data.followUps.map((f) => <TaskRow key={f.id} task={f} />)}</ul> : <Empty title="Nothing here.">{view === 'overdue' ? 'No overdue follow-ups.' : 'Schedule follow-ups from a lead.'}</Empty>)}
      </Query>
    </>
  );
}
