import { calls, fail, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import AppSettings from '../app/o/[org]/p/[project]/a/[app]/settings/page';
import ProjectSettings from '../app/o/[org]/p/[project]/settings/page';
import { APP, APP_URL } from './fixtures';

const KEYS = `${APP_URL}/keys`;
const TOKENS = '/v1/orgs/acme/projects/shop/ci-tokens';
const mutations = () => calls.filter((c) => c.method !== 'GET');

describe('app settings: keys', () => {
  beforeEach(() => {
    nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
    routes.set(`GET ${APP_URL}`, APP);
    routes.set(`GET ${KEYS}`, [
      {
        id: 'key_1',
        algorithm: 'ed25519',
        keyId: 'main',
        status: 'active',
        publicKey: 'MCow…',
        createdAt: '2026-12-20T00:00:00Z',
        retiredAt: null,
      },
      {
        id: 'key_0',
        algorithm: 'ed25519',
        keyId: 'old',
        status: 'retired',
        publicKey: 'MCow…',
        createdAt: '2026-12-01T00:00:00Z',
        retiredAt: '2026-12-10T00:00:00Z',
      },
    ]);
  });

  test('shows the app id and the keys with their status', async () => {
    render(<AppSettings />);
    expect((await screen.findAllByText('app_qjz27sdewa5n')).length).toBeGreaterThan(0);
    const rows = within(screen.getByRole('table', { name: 'Signing keys' }));
    expect(rows.getByText('main')).toBeDefined();
    expect(rows.getByText('Active')).toBeDefined();
    expect(rows.getByText('Retired')).toBeDefined();
    expect(rows.getAllByRole('button', { name: /Retire/ })).toHaveLength(1);
  });

  test('retire asks to confirm, then posts and refetches', async () => {
    routes.set(`POST ${KEYS}/key_1/retire`, {});
    render(<AppSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retire main…' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Retire key main?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Retire' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: `${KEYS}/key_1/retire`, body: undefined },
      ]),
    );
    await waitFor(() => expect(calls.filter((c) => c.path === KEYS).length).toBe(2));
  });
});

describe('project settings: CI tokens', () => {
  beforeEach(() => {
    nav.params = { org: 'acme', project: 'shop' };
    nav.pathname = '/o/acme/p/shop/settings';
    routes.set(`GET ${TOKENS}`, {
      items: [
        {
          id: 'cit_1',
          name: 'github-actions',
          prefix: 'ota_ci_9f3k',
          scopes: [{ env: 'production', actions: ['read', 'publish'] }],
          expiresAt: '2027-03-01T00:00:00Z',
          lastUsedAt: null,
          createdAt: '2026-12-01T00:00:00Z',
        },
      ],
    });
  });

  test('create sends { name, expiresInDays, scopes } and shows the token once', async () => {
    routes.set(`POST ${TOKENS}`, {
      id: 'cit_2',
      name: 'ci',
      token: 'ota_ci_SECRETVALUE',
      prefix: 'ota_ci_SECR',
      expiresAt: '2027-03-01T00:00:00Z',
      scopes: [],
    });
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ProjectSettings />);
    await screen.findByText('github-actions');
    fireEvent.change(screen.getByLabelText('Token name'), { target: { value: 'ci' } });
    fireEvent.change(screen.getByLabelText('Expires in (days)'), { target: { value: '30' } });
    fireEvent.click(screen.getByLabelText('staging publish'));
    fireEvent.click(screen.getByLabelText('production read'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByText('ota_ci_SECRETVALUE')).toBeDefined();
    expect(mutations()).toEqual([
      {
        method: 'POST',
        path: TOKENS,
        body: {
          name: 'ci',
          expiresInDays: 30,
          scopes: [
            { env: 'staging', actions: ['publish'] },
            { env: 'production', actions: ['read'] },
          ],
        },
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('ota_ci_SECRETVALUE');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('ota_ci_SECRETVALUE')).toBeNull();
  });

  test('no scope chosen → no request, a message', async () => {
    render(<ProjectSettings />);
    await screen.findByText('github-actions');
    fireEvent.change(screen.getByLabelText('Token name'), { target: { value: 'ci' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByText('Choose at least one environment action.')).toBeDefined();
    expect(mutations()).toEqual([]);
  });

  test('the fresh-session error links to sign-in with next', async () => {
    routes.set(`POST ${TOKENS}`, fail('reauth_required', 'Sign in again to do this.'));
    render(<ProjectSettings />);
    await screen.findByText('github-actions');
    fireEvent.change(screen.getByLabelText('Token name'), { target: { value: 'ci' } });
    fireEvent.click(screen.getByLabelText('production publish'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    const link = await screen.findByRole('link', { name: 'Sign in again' });
    expect(link.getAttribute('href')).toBe('/sign-in?next=%2Fo%2Facme%2Fp%2Fshop%2Fsettings');
  });

  test('revoke asks to confirm, then deletes', async () => {
    routes.set(`DELETE ${TOKENS}/cit_1`, {});
    render(<ProjectSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke github-actions…' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    await waitFor(() =>
      expect(mutations()).toEqual([{ method: 'DELETE', path: `${TOKENS}/cit_1`, body: undefined }]),
    );
  });
});
