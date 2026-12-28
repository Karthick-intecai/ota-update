import { calls, fail, ME, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import TeamPage from '../app/o/[org]/settings/team/page';

const ORG = '/v1/orgs/acme';
const mutations = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  nav.params = { org: 'acme' };
  routes.set(`GET ${ORG}`, { id: 'org_x', slug: 'acme', name: 'Acme', requireTwoFactor: false });
  routes.set(`GET ${ORG}/members`, [
    { userId: 'u1', email: 'owner@acme.example', name: 'Owner', role: 'owner' },
    { userId: 'u2', email: 'dev@acme.example', name: 'Dev', role: 'developer' },
  ]);
  routes.set(`GET ${ORG}/invitations`, [
    {
      id: 'inv_1',
      email: 'new@acme.example',
      role: 'viewer',
      invitedBy: 'u1',
      expiresAt: '2027-01-02T00:00:00Z',
      createdAt: '2026-12-26T00:00:00Z',
    },
  ]);
});

const row = async (text: string) => (await screen.findByText(text)).closest('tr')!;

describe('team', () => {
  test('members with roles; changing a role sends PATCH { role }', async () => {
    routes.set(`PATCH ${ORG}/members/u2`, {});
    render(<TeamPage />);
    const dev = within(await row('dev@acme.example'));
    fireEvent.change(dev.getByLabelText('Role for dev@acme.example'), {
      target: { value: 'admin' },
    });
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'PATCH', path: `${ORG}/members/u2`, body: { role: 'admin' } },
      ]),
    );
    expect((await row('owner@acme.example')).querySelectorAll('td')[1]!.textContent).toBe('Owner');
  });

  test('remove asks to confirm, then deletes', async () => {
    routes.set(`DELETE ${ORG}/members/u2`, {});
    render(<TeamPage />);
    fireEvent.click(within(await row('dev@acme.example')).getByRole('button', { name: 'Remove…' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'DELETE', path: `${ORG}/members/u2`, body: undefined },
      ]),
    );
  });

  test('invite sends { email, role }; server errors show inline', async () => {
    routes.set(`POST ${ORG}/invitations`, fail('conflict', 'That person is already a member.'));
    render(<TeamPage />);
    await row('dev@acme.example');
    const roles = [...(screen.getByLabelText('Invite role') as HTMLSelectElement).options].map(
      (o) => o.value,
    );
    expect(roles).toEqual(['admin', 'developer', 'viewer']);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dev@acme.example' } });
    fireEvent.change(screen.getByLabelText('Invite role'), { target: { value: 'viewer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('That person is already a member.')).toBeDefined();
    expect(mutations()).toEqual([
      {
        method: 'POST',
        path: `${ORG}/invitations`,
        body: { email: 'dev@acme.example', role: 'viewer' },
      },
    ]);
  });

  test('invitations: resend and revoke', async () => {
    routes.set(`POST ${ORG}/invitations/inv_1/resend`, {});
    routes.set(`DELETE ${ORG}/invitations/inv_1`, {});
    render(<TeamPage />);
    const inv = within(await row('new@acme.example'));
    fireEvent.click(inv.getByRole('button', { name: 'Resend' }));
    fireEvent.click(inv.getByRole('button', { name: 'Revoke' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: `${ORG}/invitations/inv_1/resend`, body: undefined },
        { method: 'DELETE', path: `${ORG}/invitations/inv_1`, body: undefined },
      ]),
    );
  });

  test('the owner transfers ownership with confirm and demoteSelf', async () => {
    routes.set(`POST ${ORG}/transfer-ownership`, {});
    render(<TeamPage />);
    fireEvent.change(await screen.findByLabelText('New owner'), { target: { value: 'u2' } });
    fireEvent.click(screen.getByLabelText('Make me an admin afterwards'));
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership…' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Transfer' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        {
          method: 'POST',
          path: `${ORG}/transfer-ownership`,
          body: { userId: 'u2', demoteSelf: true },
        },
      ]),
    );
  });

  test('a non-owner sees no transfer control and no role selects', async () => {
    routes.set('GET /v1/me', { ...ME, orgs: [{ slug: 'acme', name: 'Acme', role: 'developer' }] });
    render(<TeamPage />);
    await row('dev@acme.example');
    expect(screen.queryByLabelText('New owner')).toBeNull();
    expect(screen.queryByLabelText('Role for dev@acme.example')).toBeNull();
  });
});

describe('require two-factor', () => {
  const owner2fa = () =>
    routes.set(`GET ${ORG}/members`, [
      {
        userId: 'u1',
        email: 'owner@acme.example',
        name: 'Owner',
        role: 'owner',
        twoFactorEnabled: true,
      },
      {
        userId: 'u2',
        email: 'dev@acme.example',
        name: 'Dev',
        role: 'developer',
        twoFactorEnabled: false,
      },
    ]);

  test('the owner turns it on: PATCH { requireTwoFactor: true }', async () => {
    owner2fa();
    routes.set(`PATCH ${ORG}/security`, {
      id: 'org_x',
      slug: 'acme',
      name: 'Acme',
      requireTwoFactor: true,
    });
    render(<TeamPage />);
    const toggle = (await screen.findByLabelText(
      'Require two-factor authentication for all members',
    )) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'PATCH', path: `${ORG}/security`, body: { requireTwoFactor: true } },
      ]),
    );
  });

  test('two_factor_needed_first shows the message and a link to set it up', async () => {
    routes.set(
      `PATCH ${ORG}/security`,
      fail(
        'two_factor_needed_first',
        'Turn on two-factor authentication for your own account first.',
      ),
    );
    render(<TeamPage />);
    fireEvent.click(
      await screen.findByLabelText('Require two-factor authentication for all members'),
    );
    expect(
      await screen.findByText('Turn on two-factor authentication for your own account first.'),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set up two-factor' }).getAttribute('href')).toBe(
      '/account/security',
    );
  });

  test('a developer does not see the setting', async () => {
    routes.set('GET /v1/me', { ...ME, orgs: [{ slug: 'acme', name: 'Acme', role: 'developer' }] });
    render(<TeamPage />);
    await screen.findByText('dev@acme.example');
    expect(screen.queryByLabelText('Require two-factor authentication for all members')).toBeNull();
  });

  test('a 2FA column shows On/Off when the server sends it', async () => {
    owner2fa();
    render(<TeamPage />);
    expect(within(await row('owner@acme.example')).getByText('On')).toBeTruthy();
    expect(within(await row('dev@acme.example')).getByText('Off')).toBeTruthy();
  });

  test('no 2FA column when the server leaves it out', async () => {
    render(<TeamPage />);
    await screen.findByText('dev@acme.example');
    expect(screen.queryByRole('columnheader', { name: '2FA' })).toBeNull();
  });
});
