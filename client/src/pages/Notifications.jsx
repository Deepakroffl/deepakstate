import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { fmt } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import { Badge, Button, Empty, PageHeader, Pager, Query, useAction } from '../components/ui.jsx';

export default function Notifications() {
  const { zone } = useSession();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['notifications', page], queryFn: () => api.get(`/notifications?page=${page}`) });
  const read = useAction((id) => api.post(`/notifications/${id}/read`));
  const all = useAction(() => api.post('/notifications/read-all'));
  return (
    <>
      <PageHeader title="Notifications"><Button onClick={() => all.mutate()} disabled={!q.data?.unread}>Mark all as read</Button></PageHeader>
      <Query q={q}>
        {(d) => (d.items.length ? (
          <>
            <ul className="space-y-2">
              {d.items.map((n) => (
                <li key={n.id} className={`card flex flex-wrap items-center justify-between gap-2 ${n.readAt ? 'opacity-70' : 'border-l-4 border-l-brand-600'}`}>
                  <div>
                    <p className="font-medium">{!n.readAt && <Badge tone="blue">Unread</Badge>} {n.title}</p>
                    <p className="text-sm text-slate-600">{n.body}</p>
                    <p className="text-xs text-slate-500">{fmt(n.createdAt, zone)}</p>
                  </div>
                  <div className="flex gap-2">
                    {n.link && <Link className="btn btn-secondary btn-sm" to={n.link} onClick={() => !n.readAt && read.mutate(n.id)}>Open</Link>}
                    {!n.readAt && <Button small onClick={() => read.mutate(n.id)}>Mark read</Button>}
                  </div>
                </li>
              ))}
            </ul>
            <Pager page={page} pageSize={30} total={d.total} onPage={setPage} />
          </>
        ) : <Empty title="No notifications yet." />)}
      </Query>
    </>
  );
}
