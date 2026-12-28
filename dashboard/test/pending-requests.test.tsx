import { calls, ME, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import AppPage from '../app/o/[org]/p/[project]/a/[app]/page';
import { APP, APP_URL, release } from './fixtures';

const R1 = '3bced268-0000-4000-8000-000000000000';
const REQ = 'aa11bb22-0000-4000-8000-000000000000';
const REQUESTS = `${APP_URL}/deployment-requests`;
const DEP = `${APP_URL}/environments/production/channels/default/deployments/android/1.0.0`;

const pending = (requester = { kind: 'user', id: 'u2', name: 'Dev' }) => ({
  id: REQ,
  env: 'production',
  channel: 'default',
  platform: 'android',
  runtimeVersion: '1.0.0',
  releaseId: R1,
  rolloutPercent: 25,
  status: 'pending',
  requestedBy: requester,
  createdAt: '2026-12-28T10:00:00Z',
  expiresAt: '2027-01-04T10:00:00Z',
  decidedBy: null,
  decidedAt: null,
  reason: null,
});

let requests: ReturnType<typeof pending>[];

beforeEach(() => {
  nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
  requests = [pending()];
  routes.set(`GET ${APP_URL}`, APP);
  routes.set(`GET ${APP_URL}/deployments`, []);
  routes.set(`GET ${REQUESTS}`, () => requests);
  routes.set(`GET ${APP_URL}/releases`, { items: [release(R1)], nextCursor: null });
  routes.set(`GET ${APP_URL}/environments`, [
    { name: 'production', channels: [{ name: 'default' }] },
  ]);
});

const mutations = () => calls.filter((c) => c.method !== 'GET');
const gets = (path: string) => calls.filter((c) => c.method === 'GET' && c.path === path).length;
const section = async () =>
  within(
    (await screen.findByRole('heading', { name: 'Waiting for approval' })).closest('section')!,
  );
const asRole = (role: string, userId = 'u1') =>
  routes.set('GET /v1/me', {
    ...ME,
    user: { ...ME.user, id: userId },
    orgs: [{ slug: 'acme', name: 'Acme', role }],
  });

describe('waiting for approval', () => {
  test('shows the target, release, rollout and who asked', async () => {
    render(<AppPage />);
    const s = await section();
    expect(s.getByText(/production \/ default · Android 1\.0\.0/)).toBeDefined();
    expect(s.getByText(/3bced268/)).toBeDefined();
    expect(s.getByText(/25%/)).toBeDefined();
    expect(s.getByText(/Dev/)).toBeDefined();
  });

  test('the owner approves: posts, then refetches requests and deployments', async () => {
    routes.set(`POST ${REQUESTS}/${REQ}/approve`, () => {
      requests = [];
      return {};
    });
    render(<AppPage />);
    const s = await section();
    const before = gets(`${APP_URL}/deployments`);
    fireEvent.click(await s.findByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: `${REQUESTS}/${REQ}/approve`, body: {} },
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Waiting for approval' })).toBeNull(),
    );
    expect(gets(`${APP_URL}/deployments`)).toBeGreaterThan(before);
  });

  test('reject asks for an optional reason and sends it', async () => {
    routes.set(`POST ${REQUESTS}/${REQ}/reject`, () => {
      requests = [];
      return {};
    });
    render(<AppPage />);
    const s = await section();
    fireEvent.click(await s.findByRole('button', { name: 'Reject…' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Reject this release?' }));
    fireEvent.change(dialog.getByLabelText('Reason (optional)'), {
      target: { value: 'Wait for QA.' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Reject' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: `${REQUESTS}/${REQ}/reject`, body: { reason: 'Wait for QA.' } },
      ]),
    );
  });

  test('the person who asked sees Cancel, not Approve', async () => {
    asRole('developer', 'u2');
    routes.set(`POST ${REQUESTS}/${REQ}/cancel`, () => {
      requests = [];
      return {};
    });
    render(<AppPage />);
    const s = await section();
    fireEvent.click(await s.findByRole('button', { name: 'Cancel request' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: `${REQUESTS}/${REQ}/cancel`, body: {} },
      ]),
    );
    expect(s.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('an admin who asked can cancel but not approve their own', async () => {
    asRole('admin', 'u2');
    render(<AppPage />);
    const s = await section();
    await s.findByRole('button', { name: 'Cancel request' });
    expect(s.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('another developer sees the request but no buttons', async () => {
    asRole('developer', 'u9');
    render(<AppPage />);
    const s = await section();
    await waitFor(() => expect(gets('/v1/me')).toBeGreaterThan(0));
    expect(s.queryByRole('button')).toBeNull();
  });

  test('nothing waiting: no section', async () => {
    requests = [];
    render(<AppPage />);
    await screen.findByRole('heading', { name: 'Deployments' });
    await waitFor(() => expect(gets(REQUESTS)).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Waiting for approval' })).toBeNull();
  });

  test('a deploy that has to wait says so and shows the request', async () => {
    requests = [];
    routes.set(`PUT ${DEP}`, () => {
      requests = [pending({ kind: 'user', id: 'u1', name: 'Owner' })];
      return { status: 'pending_approval', request: requests[0], approveUrl: 'x' };
    });
    render(<AppPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy…' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Deploy 3bced268' }));
    await dialog.findByRole('option', { name: 'production / default' });
    fireEvent.change(dialog.getByLabelText('Environment and channel'), {
      target: { value: 'production/default' },
    });
    fireEvent.change(dialog.getByLabelText(/Type/), { target: { value: 'default' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Deploy' }));
    expect(
      await dialog.findByText('Sent for approval. An owner or admin will review it.'),
    ).toBeDefined();
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await section();
  });
});
