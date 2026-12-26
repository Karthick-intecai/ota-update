import { calls, fail, ME, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import TeamPage from '../app/o/[org]/settings/team/page';

const ORG = '/v1/orgs/acme';
const mutations = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  nav.params = { org: 'acme' };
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
