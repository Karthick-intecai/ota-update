import { calls, fail, ME, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { ReleaseRules } from '../components/release-rules';
import { APP_URL } from './fixtures';

const rulesUrl = (env: string) => `${APP_URL}/environments/${env}/rules`;
const mutations = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
  nav.pathname = '/o/acme/p/shop/a/rn-app/settings';
  routes.set('GET /v1/orgs/acme/members', [
    { userId: 'u1', email: 'owner@acme.example', name: 'Owner', role: 'owner' },
    { userId: 'u2', email: 'dev@acme.example', name: 'Dev', role: 'developer' },
    { userId: 'u3', email: 'view@acme.example', name: 'Viewer', role: 'viewer' },
  ]);
  routes.set(`GET ${rulesUrl('development')}`, {
    releaseAccess: 'developers',
    requireApproval: false,
    releasers: [],
  });
  routes.set(`GET ${rulesUrl('staging')}`, {
    releaseAccess: 'developers',
    requireApproval: false,
    releasers: [],
  });
  routes.set(`GET ${rulesUrl('production')}`, {
    releaseAccess: 'admins',
    requireApproval: false,
    releasers: [],
  });
});

const envGroup = async (name: string) =>
  within(await screen.findByRole('group', { name: `${name} release rules` }));

describe('release rules', () => {
  test('one row per environment with its current values', async () => {
    render(<ReleaseRules />);
    const prod = await envGroup('production');
    expect((prod.getByLabelText('Who can release') as HTMLSelectElement).value).toBe('admins');
    expect((prod.getByLabelText('Require approval') as HTMLInputElement).checked).toBe(false);
    const staging = await envGroup('staging');
    expect((staging.getByLabelText('Who can release') as HTMLSelectElement).value).toBe(
      'developers',
    );
    await envGroup('development');
  });

  test('owner picks chosen developers, ticks one, saves', async () => {
    routes.set(`PUT ${rulesUrl('production')}`, {
      releaseAccess: 'selected',
      requireApproval: false,
      releasers: [{ userId: 'u2', email: 'dev@acme.example', name: 'Dev' }],
    });
    render(<ReleaseRules />);
    const prod = await envGroup('production');
    fireEvent.change(prod.getByLabelText('Who can release'), { target: { value: 'selected' } });
    // Only developers can be chosen.
    expect(prod.queryByLabelText('Viewer')).toBeNull();
    fireEvent.click(await prod.findByLabelText('Dev'));
    fireEvent.click(prod.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        {
          method: 'PUT',
          path: rulesUrl('production'),
          body: { releaseAccess: 'selected', requireApproval: false, releaserIds: ['u2'] },
        },
      ]),
    );
    expect(await prod.findByText('Saved.')).toBeDefined();
  });

  test('turning on "Require approval" sends requireApproval: true', async () => {
    routes.set(`PUT ${rulesUrl('staging')}`, {
      releaseAccess: 'developers',
      requireApproval: true,
      releasers: [],
    });
    render(<ReleaseRules />);
    const staging = await envGroup('staging');
    fireEvent.click(staging.getByLabelText('Require approval'));
    fireEvent.click(staging.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        {
          method: 'PUT',
          path: rulesUrl('staging'),
          body: { releaseAccess: 'developers', requireApproval: true, releaserIds: [] },
        },
      ]),
    );
  });

  test('a developer sees the rules but cannot change them', async () => {
    routes.set('GET /v1/me', {
      ...ME,
      orgs: [{ slug: 'acme', name: 'Acme', role: 'developer' }],
    });
    render(<ReleaseRules />);
    const prod = await envGroup('production');
    await waitFor(() =>
      expect((prod.getByLabelText('Who can release') as HTMLSelectElement).disabled).toBe(true),
    );
    expect((prod.getByLabelText('Require approval') as HTMLInputElement).disabled).toBe(true);
    expect(prod.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('a stale sign-in shows "Sign in again"', async () => {
    routes.set(`PUT ${rulesUrl('production')}`, fail('reauth_required', 'Sign in again.'));
    render(<ReleaseRules />);
    const prod = await envGroup('production');
    fireEvent.click(prod.getByLabelText('Require approval'));
    fireEvent.click(prod.getByRole('button', { name: 'Save' }));
    const link = await prod.findByRole('link', { name: 'Sign in again' });
    expect(link.getAttribute('href')).toContain(
      encodeURIComponent('/o/acme/p/shop/a/rn-app/settings'),
    );
  });
});
