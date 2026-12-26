import { calls, fail, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import ProjectPage from '../app/o/[org]/p/[project]/page';
import AppPage from '../app/o/[org]/p/[project]/a/[app]/page';
import { APP, APP_URL, release } from './fixtures';

describe('project page: apps', () => {
  beforeEach(() => {
    nav.params = { org: 'acme', project: 'shop' };
  });

  test('lists apps with framework and platforms', async () => {
    routes.set('GET /v1/orgs/acme/projects/shop/apps', [APP]);
    render(<ProjectPage />);
    const link = await screen.findByRole('link', { name: 'Shop app' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/shop/a/rn-app');
    expect(screen.getByText('React Native · Android, iOS')).toBeDefined();
  });

  test('create posts the API body and shows field errors from the server', async () => {
    routes.set('GET /v1/orgs/acme/projects/shop/apps', []);
    routes.set(
      'POST /v1/orgs/acme/projects/shop/apps',
      fail('validation_failed', 'Check the fields.', [{ path: 'slug', message: 'Is taken.' }]),
    );
    render(<ProjectPage />);
    await screen.findByText(/No apps yet/);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Shop' } });
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'shop-app' } });
    fireEvent.change(screen.getByLabelText('Framework'), { target: { value: 'expo' } });
    fireEvent.click(screen.getByLabelText('iOS'));
    fireEvent.click(screen.getByRole('button', { name: 'Create app' }));
    expect(await screen.findByText('Is taken.')).toBeDefined();
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/v1/orgs/acme/projects/shop/apps',
      body: { name: 'Shop', slug: 'shop-app', framework: 'expo', platforms: ['android'] },
    });
  });
});

describe('app page: releases', () => {
  beforeEach(() => {
    nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
    routes.set(`GET ${APP_URL}`, APP);
    routes.set(`GET ${APP_URL}/deployments`, []);
  });

  test('the table shows short id, platform, runtime, message, time and the funnel', async () => {
    routes.set(`GET ${APP_URL}/releases`, {
      items: [release('3bced268-1111-4000-8000-000000000000')],
      nextCursor: null,
    });
    render(<AppPage />);
    const row = (await screen.findByRole('link', { name: '3bced268' })).closest('tr')!;
    const cells = within(row);
    expect(cells.getByText('Android · 1.0.0')).toBeDefined();
    expect(cells.getByText('Fix cart total')).toBeDefined();
    expect(row.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-26T10:00:00.000Z');
    for (const n of ['4,210', '4,388', '3,902', '37']) expect(cells.getByText(n)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('"Load more" fetches ?cursor=<nextCursor> and appends', async () => {
    routes.set(`GET ${APP_URL}/releases`, {
      items: [release('aaaaaaaa-0000-4000-8000-000000000000')],
      nextCursor: 'aaaaaaaa-0000-4000-8000-000000000000',
    });
    routes.set(`GET ${APP_URL}/releases?cursor=aaaaaaaa-0000-4000-8000-000000000000`, {
      items: [release('bbbbbbbb-0000-4000-8000-000000000000', { message: 'Older' })],
      nextCursor: null,
    });
    render(<AppPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Older')).toBeDefined();
    expect(screen.getByRole('link', { name: 'aaaaaaaa' })).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
  });

  test('the empty state says to run ota release', async () => {
    routes.set(`GET ${APP_URL}/releases`, { items: [], nextCursor: null });
    render(<AppPage />);
    expect(await screen.findByText(/No releases yet/)).toBeDefined();
    expect(screen.getAllByText('ota release').length).toBeGreaterThan(0);
  });
});
