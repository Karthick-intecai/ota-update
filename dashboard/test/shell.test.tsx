import { calls, fail, ME, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import Home from '../app/page';
import OrgLayout from '../app/o/[org]/layout';
import OrgPage from '../app/o/[org]/page';
import { safeNext } from '../lib/session';
import SetupTwoFactorPage from '../app/setup-2fa/page';

describe('/', () => {
  test('goes to the stored last org', async () => {
    localStorage.setItem('ota.lastOrg', 'zeta');
    render(<Home />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/o/zeta'));
  });

  test('goes to the first org by name when none is stored (or the stored one is gone)', async () => {
    localStorage.setItem('ota.lastOrg', 'gone');
    render(<Home />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/o/acme'));
  });

  test('goes to /welcome with no orgs', async () => {
    routes.set('GET /v1/me', { user: { id: 'u', email: 'a@b.c', name: 'A' }, orgs: [] });
    render(<Home />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/welcome'));
  });

  test('goes to sign-in when signed out', async () => {
    routes.set('GET /v1/me', fail('unauthenticated', 'Sign in first.'));
    render(<Home />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/sign-in?next=%2F'));
  });
});

describe('org pages', () => {
  test('a 401 from /v1/me sends the visitor to sign-in with next', async () => {
    nav.pathname = '/o/acme';
    nav.params = { org: 'acme' };
    routes.set('GET /v1/me', fail('unauthenticated', 'Sign in first.'));
    render(
      <OrgLayout>
        <p>secret</p>
      </OrgLayout>,
    );
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/sign-in?next=%2Fo%2Facme'));
    expect(screen.queryByText('secret')).toBeNull();
  });

  test('the layout shows the top bar, remembers the org, and renders the page', async () => {
    nav.pathname = '/o/acme';
    nav.params = { org: 'acme' };
    render(
      <OrgLayout>
        <p>inside</p>
      </OrgLayout>,
    );
    expect(await screen.findByText('inside')).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Organization' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Team' }).getAttribute('href')).toBe(
      '/o/acme/settings/team',
    );
    expect(localStorage.getItem('ota.lastOrg')).toBe('acme');
  });

  test('/o/acme lists projects and creating one posts { name, slug } and shows it', async () => {
    nav.params = { org: 'acme' };
    const projects = [{ id: 'p1', slug: 'shop', name: 'Shop' }];
    routes.set('GET /v1/orgs/acme/projects', () => projects);
    routes.set(
      'POST /v1/orgs/acme/projects',
      ({ json }: { json: { name: string; slug: string } }) => {
        const p = { id: 'p2', ...json };
        projects.push(p);
        return p;
      },
    );
    render(<OrgPage />);
    expect((await screen.findByRole('link', { name: 'Shop' })).getAttribute('href')).toBe(
      '/o/acme/p/shop',
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Games' } });
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'games' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('link', { name: 'Games' })).toBeDefined();
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/v1/orgs/acme/projects',
      body: { name: 'Games', slug: 'games' },
    });
  });

  test('an org the user is not in shows "Not found or no access"', async () => {
    nav.params = { org: 'bravo' };
    routes.set('GET /v1/orgs/bravo/projects', fail('not_found', 'No such organization.'));
    render(<OrgPage />);
    expect(await screen.findByText('Not found or no access')).toBeDefined();
  });
});

test('sign-in returns only to paths on this site', () => {
  expect(safeNext('/o/acme/p/shop')).toBe('/o/acme/p/shop');
  expect(safeNext('//evil.example/x')).toBe('/');
  expect(safeNext('https://evil.example')).toBe('/');
  expect(safeNext('/\\evil.example')).toBe('/');
  expect(safeNext(null)).toBe('/');
  expect(safeNext('/\t/evil.example')).toBe('/');
  expect(safeNext('/\n/evil.example')).toBe('/');
  expect(safeNext('/\r/evil.example/x')).toBe('/');
  expect(safeNext('/o/acme?x=1#top')).toBe('/o/acme?x=1#top');
});

describe('two-factor prompt and banner', () => {
  const me = (twoFactorEnabled: boolean, twoFactorPrompted: boolean) => ({
    ...ME,
    user: { ...ME.user, twoFactorEnabled, twoFactorPrompted },
  });
  const inOrg = () => {
    nav.params = { org: 'acme' };
    nav.pathname = '/o/acme';
    routes.set('GET /v1/orgs/acme', {
      id: 'org_x',
      slug: 'acme',
      name: 'Acme',
      requireTwoFactor: false,
    });
    routes.set('GET /v1/orgs/acme/projects', []);
    return render(
      <OrgLayout>
        <p>org page</p>
      </OrgLayout>,
    );
  };

  test('a new account (not prompted, 2FA off) is sent to /setup-2fa with next', async () => {
    routes.set('GET /v1/me', me(false, false));
    inOrg();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/setup-2fa?next=%2Fo%2Facme'));
  });

  test('"Skip for now" records the prompt and goes to next', async () => {
    routes.set('GET /v1/me', me(false, false));
    routes.set('POST /v1/me/two-factor-prompt', undefined);
    window.history.replaceState(null, '', '/setup-2fa?next=%2Fo%2Facme');
    nav.pathname = '/setup-2fa';
    render(<SetupTwoFactorPage />);
    expect(
      await screen.findByRole('heading', {
        name: 'Protect your account with two-factor authentication',
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/o/acme'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/v1/me/two-factor-prompt')).toBe(
      true,
    );
    window.history.replaceState(null, '', '/');
  });

  test('"Set up now" records the prompt and goes to /account/security', async () => {
    routes.set('GET /v1/me', me(false, false));
    routes.set('POST /v1/me/two-factor-prompt', undefined);
    nav.pathname = '/setup-2fa';
    render(<SetupTwoFactorPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up now' }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/account/security'));
    expect(calls.some((c) => c.path === '/v1/me/two-factor-prompt')).toBe(true);
  });

  test('banner while 2FA is off: links to setup; × hides it for 7 days', async () => {
    routes.set('GET /v1/me', me(false, true));
    inOrg();
    expect(await screen.findByText('Two-factor authentication is off.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set it up' }).getAttribute('href')).toBe(
      '/account/security',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hide for 7 days' }));
    expect(screen.queryByText('Two-factor authentication is off.')).toBeNull();
    const until = Number(localStorage.getItem('ota.2faBannerHiddenUntil'));
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    expect(Math.abs(until - (Date.now() + sevenDays))).toBeLessThan(60_000);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  test('no banner when 2FA is on; the top bar links to Account', async () => {
    routes.set('GET /v1/me', me(true, true));
    inOrg();
    expect(await screen.findByText('org page')).toBeTruthy();
    expect(screen.queryByText('Two-factor authentication is off.')).toBeNull();
    expect(screen.getByRole('link', { name: 'Account' }).getAttribute('href')).toBe(
      '/account/security',
    );
  });
});

describe('organization that requires two-factor', () => {
  test('a member without it sees the setup panel instead of the page', async () => {
    nav.params = { org: 'acme' };
    nav.pathname = '/o/acme';
    routes.set(
      'GET /v1/orgs/acme',
      fail(
        'two_factor_required',
        'Acme requires two-factor authentication. Set it up at http://localhost:3000/account/security.',
      ),
    );
    render(
      <OrgLayout>
        <p>org page</p>
      </OrgLayout>,
    );
    expect(await screen.findByText(/Acme requires two-factor authentication/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set up two-factor' }).getAttribute('href')).toBe(
      '/account/security',
    );
    expect(screen.queryByText('org page')).toBeNull();
  });

  test('the panel lets the member leave the organization', async () => {
    nav.params = { org: 'acme' };
    nav.pathname = '/o/acme';
    routes.set(
      'GET /v1/orgs/acme',
      fail('two_factor_required', 'Acme requires two-factor authentication.'),
    );
    routes.set(`DELETE /v1/orgs/acme/members/${ME.user.id}`, undefined);
    render(
      <OrgLayout>
        <p>org page</p>
      </OrgLayout>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Leave organization' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave Acme' }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(
      calls.some((c) => c.method === 'DELETE' && c.path === `/v1/orgs/acme/members/${ME.user.id}`),
    ).toBe(true);
  });
});
