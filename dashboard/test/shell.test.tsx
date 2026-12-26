import { calls, fail, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import Home from '../app/page';
import OrgLayout from '../app/o/[org]/layout';
import OrgPage from '../app/o/[org]/page';
import { safeNext } from '../lib/session';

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
