import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { SessionContext } from '../lib/session.js';
import Leads from '../pages/Leads.jsx';
import Import from '../pages/Import.jsx';
import { fmt, quickTimes, fromInput } from '../lib/format.js';

const session = { user: { id: 'u', name: 'A' }, role: 'OWNER', workspace: { id: 'w', timezone: 'Asia/Kolkata' }, workspaces: [] };
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: () => Promise.resolve(body) });
const show = (ui, value = session) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><SessionContext.Provider value={value}>{ui}</SessionContext.Provider></MemoryRouter>
  </QueryClientProvider>,
);
const stub = (leads) => vi.stubGlobal('fetch', vi.fn((url) => {
  if (url.startsWith('/api/v1/leads?') || url === '/api/v1/leads') return leads();
  return reply(200, { projects: [], members: [], sources: [], campaigns: [], imports: [] });
}));

beforeEach(() => vi.unstubAllGlobals());

describe('lead list states', () => {
  it('shows loading', () => {
    stub(() => new Promise(() => {}));
    show(<Leads />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });
  it('shows empty', async () => {
    stub(() => reply(200, { leads: [], total: 0, page: 1, pageSize: 25 }));
    show(<Leads />);
    expect(await screen.findByText('No leads match.')).toBeInTheDocument();
  });
  it('shows an error with a retry that works', async () => {
    let fail = true;
    stub(() => (fail ? reply(500, { error: { message: 'Database is down' } }) : reply(200, { leads: [], total: 0, page: 1, pageSize: 25 })));
    show(<Leads />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Database is down');
    fail = false;
    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByText('No leads match.')).toBeInTheDocument();
  });
  it('shows permission denied', async () => {
    stub(() => reply(403, { error: { code: 'FORBIDDEN', message: 'No access.' } }));
    show(<Leads />);
    expect(await screen.findByText('Permission denied')).toBeInTheDocument();
  });
  it('labels overdue and unassigned in words, not just colour', async () => {
    stub(() => reply(200, { total: 1, page: 1, pageSize: 25, leads: [{ id: '1', name: 'Asha', stage: 'NEW', priority: 'HIGH', projectName: 'P', assigneeName: null, nextFollowUpAt: '2020-01-01T00:00:00Z', sourceReceivedAt: '2020-01-01T00:00:00Z' }] }));
    show(<Leads />);
    await waitFor(() => expect(screen.getAllByText(/Overdue ·/).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/Unassigned/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/High priority/).length).toBeGreaterThan(0);
  });
  it('hides owner actions from agents and denies them the import page', () => {
    stub(() => new Promise(() => {}));
    show(<Leads />, { ...session, role: 'AGENT' });
    expect(screen.queryByText('Add lead')).toBeNull();
    expect(screen.queryByText('Export CSV')).toBeNull();
    show(<Import />, { ...session, role: 'AGENT' });
    expect(screen.getByText(/Permission denied/)).toBeInTheDocument();
  });
});

describe('workspace time', () => {
  it('displays UTC timestamps in Asia/Kolkata', () => {
    expect(fmt('2026-12-21T09:00:00.000Z', 'Asia/Kolkata')).toBe('21 Dec 2026, 2:30 PM');
  });
  it('converts entered local time back to UTC and offers quick times', () => {
    expect(fromInput('2026-12-23T10:00', 'Asia/Kolkata')).toBe('2026-12-23T04:30:00.000Z');
    const morning = DateTime.fromISO('2026-12-22T09:07', { zone: 'Asia/Kolkata' });
    expect(quickTimes('Asia/Kolkata', morning).map((q) => q.value)).toEqual(['2026-12-22T12:15', '2026-12-23T10:00']);
    const late = DateTime.fromISO('2026-12-22T23:00', { zone: 'Asia/Kolkata' });
    expect(quickTimes('Asia/Kolkata', late).map((q) => q.label)).toEqual(['Tomorrow 10:00 AM']);
  });
});
