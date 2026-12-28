import { calls, fail, ME, nav, routes } from './setup-mocks';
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

describe('app settings: managed keys', () => {
  const managed = {
    id: 'key_m',
    algorithm: 'ed25519',
    keyId: 'managed',
    status: 'active',
    custody: 'managed',
    publicKey:
      '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAwKqssTHYEh4NRMqMgBwV/jXzzHkM7ty15AjgdSG+1ic=\n-----END PUBLIC KEY-----\n',
    certificate: null,
    createdAt: '2026-12-28T00:00:00Z',
    retiredAt: null,
  };
  const own = { ...managed, id: 'key_1', keyId: 'main', custody: 'customer' };

  beforeEach(() => {
    nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
    routes.set(`GET ${APP_URL}`, APP);
    routes.set(`GET ${KEYS}`, [managed, own]);
  });

  test('each key says who holds it; the hint explains both', async () => {
    render(<AppSettings />);
    const rows = within(await screen.findByRole('table', { name: 'Signing keys' }));
    expect(
      within(rows.getByText('managed').closest('tr')!).getByText('Managed by OTA'),
    ).toBeDefined();
    expect(within(rows.getByText('main').closest('tr')!).getByText('Your own key')).toBeDefined();
    expect(screen.getByText(/OTA’s key safe/)).toBeDefined();
  });

  test('a managed React Native key offers Copy public key', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AppSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy public key of managed' }));
    // The raw value dev.ota.publicKey / OTAPublicKey take, not the PEM.
    expect(writeText).toHaveBeenCalledWith('wKqssTHYEh4NRMqMgBwV/jXzzHkM7ty15AjgdSG+1ic=');
    expect(screen.queryByRole('button', { name: 'Copy public key of main' })).toBeNull();
  });

  test('a managed Expo key offers Download certificate', async () => {
    routes.set(`GET ${KEYS}`, [
      { ...managed, algorithm: 'rsa-v1_5-sha256', certificate: '-----BEGIN CERTIFICATE-----\n' },
    ]);
    render(<AppSettings />);
    expect(
      await screen.findByRole('button', { name: 'Download certificate for managed' }),
    ).toBeDefined();
  });

  test('Create managed key… asks for the key ID and posts it with custody managed', async () => {
    routes.set(`POST ${KEYS}`, { id: 'key_2', keyId: 'k2', custody: 'managed' });
    render(<AppSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create managed key…' }));
    fireEvent.change(screen.getByLabelText('Key ID'), { target: { value: 'k2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: KEYS, body: { keyId: 'k2', custody: 'managed' } },
      ]),
    );
    await waitFor(() => expect(calls.filter((c) => c.path === KEYS).length).toBe(2));
  });

  test('a developer sees no Create managed key…', async () => {
    routes.set('GET /v1/me', {
      ...ME,
      orgs: [{ slug: 'acme', name: 'Acme', role: 'developer' }],
    });
    render(<AppSettings />);
    await screen.findByRole('table', { name: 'Signing keys' });
    expect(screen.queryByRole('button', { name: 'Create managed key…' })).toBeNull();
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

describe('app settings: recovery column', () => {
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000 + 3_600_000).toISOString();
  const key = (keyId: string, extra: object) => ({
    id: `key_${keyId}`,
    algorithm: 'ed25519',
    keyId,
    status: 'active',
    custody: 'managed',
    publicKey: 'MCow…',
    certificate: null,
    serial: null,
    certificateNotAfter: null,
    createdAt: '2026-12-20T00:00:00Z',
    retiredAt: null,
    ...extra,
  });

  beforeEach(() => {
    nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
    routes.set(`GET ${APP_URL}`, APP);
  });

  test('protected, not certified, expiring and expired keys', async () => {
    routes.set(`GET ${KEYS}`, [
      key('rn', { serial: 2 }),
      key('fresh', {}),
      key('soon', { serial: 1, certificateNotAfter: inDays(41) }),
      key('later', { serial: 1, certificateNotAfter: inDays(200) }),
      key('gone', { serial: 1, certificateNotAfter: inDays(-3) }),
      key('own', { custody: 'customer' }),
    ]);
    render(<AppSettings />);
    const table = within(await screen.findByRole('table', { name: 'Signing keys' }));
    const cell = (keyId: string) => within(table.getByText(keyId).closest('tr')!);
    expect(cell('rn').getByText('Serial 2, protected')).toBeDefined();
    expect(cell('fresh').getByText('Not certified')).toBeDefined();
    expect(cell('soon').getByText('Expires in 41 days').className).toMatch(/amber/);
    expect(cell('later').getByText('Serial 1, protected')).toBeDefined();
    expect(cell('gone').getByText('Expired').className).toMatch(/red/);
    expect(cell('own').queryByText(/protected|certified|Expire/)).toBeNull();
  });
});
