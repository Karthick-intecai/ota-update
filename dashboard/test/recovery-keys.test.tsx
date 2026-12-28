import { fail, ME, nav, routes } from './setup-mocks';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import OrgPage from '../app/o/[org]/page';
import TeamPage from '../app/o/[org]/settings/team/page';

const ORG = '/v1/orgs/acme';
const RECOVERY = `${ORG}/recovery`;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const holder = (h: number, lastCheckedAt: string | null) => ({
  holder: h,
  ed25519PublicKey: `key${h}`,
  certificate: '-----BEGIN CERTIFICATE-----',
  lastCheckedAt,
  createdAt: daysAgo(300),
});

beforeEach(() => {
  nav.params = { org: 'acme' };
  routes.set(`GET ${ORG}`, { id: 'org_x', slug: 'acme', name: 'Acme', requireTwoFactor: false });
  routes.set(`GET ${ORG}/members`, []);
  routes.set(`GET ${ORG}/invitations`, []);
  routes.set(`GET ${ORG}/projects`, []);
});

describe('recovery keys on the team page', () => {
  test('no set: says so and names the command', async () => {
    routes.set(
      `GET ${RECOVERY}`,
      fail('no_recovery_set', 'This organization has no recovery keys.'),
    );
    render(<TeamPage />);
    const card = within(await screen.findByRole('region', { name: 'Recovery keys' }));
    expect(await card.findByText('No recovery keys')).toBeDefined();
    expect(card.getByText(/ota recovery init/)).toBeDefined();
  });

  test('two holders with their last check; one never checked is due', async () => {
    routes.set(`GET ${RECOVERY}`, { holders: [holder(1, daysAgo(10)), holder(2, null)] });
    render(<TeamPage />);
    const card = within(await screen.findByRole('region', { name: 'Recovery keys' }));
    const rows = within(await card.findByRole('table', { name: 'Recovery holders' }));
    expect(rows.getByText('Holder 1')).toBeDefined();
    expect(rows.getByText('Holder 2')).toBeDefined();
    expect(rows.getByText('Never')).toBeDefined();
    expect(rows.getAllByText('Check due')).toHaveLength(1);
  });

  test('a holder last proven 7 months ago is due', async () => {
    routes.set(`GET ${RECOVERY}`, { holders: [holder(1, daysAgo(213)), holder(2, daysAgo(5))] });
    render(<TeamPage />);
    const rows = within(await screen.findByRole('table', { name: 'Recovery holders' }));
    expect(rows.getAllByText('Check due')).toHaveLength(1);
    expect(rows.getAllByText('OK')).toHaveLength(1);
  });
});

describe('org page reminder', () => {
  test('owners and admins see it when a check is due', async () => {
    routes.set(`GET ${RECOVERY}`, { holders: [holder(1, daysAgo(213)), holder(2, daysAgo(5))] });
    render(<OrgPage />);
    expect(await screen.findByText(/recovery key check is due/i)).toBeDefined();
  });

  test('developers do not', async () => {
    routes.set('GET /v1/me', { ...ME, orgs: [{ slug: 'acme', name: 'Acme', role: 'developer' }] });
    routes.set(`GET ${RECOVERY}`, { holders: [holder(1, daysAgo(213)), holder(2, daysAgo(5))] });
    render(<OrgPage />);
    await screen.findByText(/No projects yet/);
    expect(screen.queryByText(/recovery key check is due/i)).toBeNull();
  });

  test('no reminder when every holder checked recently', async () => {
    routes.set(`GET ${RECOVERY}`, { holders: [holder(1, daysAgo(20)), holder(2, daysAgo(5))] });
    render(<OrgPage />);
    await screen.findByText(/No projects yet/);
    expect(screen.queryByText(/recovery key check is due/i)).toBeNull();
  });
});
