import { fail, nav, routes } from './setup-mocks';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import ReleasePage from '../app/o/[org]/p/[project]/a/[app]/r/[id]/page';
import { APP_URL, deployment, release } from './fixtures';

const ID = '8eb7876c-d314-4908-be2d-c653d9ba1cad';
const OTHER = '3bced268-0000-4000-8000-000000000000';

beforeEach(() => {
  nav.params = { org: 'acme', project: 'shop', app: 'rn-app', id: ID };
  routes.set(`GET ${APP_URL}/releases/${ID}`, {
    ...release(ID, {
      sequence: 6,
      message: 'New checkout flow',
      funnel: { offered: 800, downloads: 840, running: 520, failed: 208 },
      files: [
        {
          path: 'index.android.bundle',
          role: 'launch',
          sha256: 'a3f19c'.padEnd(64, '1'),
          size: 1_572_864,
          contentType: 'application/javascript',
        },
        {
          path: 'assets/logo.png',
          role: 'asset',
          sha256: '7be2d0'.padEnd(64, '2'),
          size: 12_288,
          contentType: 'image/png',
        },
      ],
    }),
    description: null,
    descriptionSignature: null,
    rollback: null,
    rollbackSignature: null,
  });
  routes.set(`GET ${APP_URL}/deployments`, [
    deployment({
      environment: 'staging',
      channel: 'beta',
      currentReleaseId: ID,
      rolloutPercent: 100,
    }),
    deployment({ currentReleaseId: OTHER }),
  ]);
});

describe('release detail', () => {
  test('facts, files, and deployments of this release only', async () => {
    render(<ReleasePage />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'New checkout flow' }),
    ).toBeDefined();
    expect(screen.getByText(ID)).toBeDefined();
    const facts = within(screen.getByRole('list', { name: 'Release facts' }));
    for (const v of ['Android', '1.0.0', '6', 'main']) expect(facts.getByText(v)).toBeDefined();
    const files = within(screen.getByRole('table', { name: 'Files' }));
    expect(files.getByText('index.android.bundle')).toBeDefined();
    expect(files.getByText('1.5 MB')).toBeDefined();
    expect(files.getByText('a3f19c11…')).toBeDefined();
    const deps = within(screen.getByRole('table', { name: 'Deployments' }));
    expect(deps.getByText('staging / beta')).toBeDefined();
    expect(deps.queryByText('production / default')).toBeNull();
  });

  test('the funnel shows four numbers with bars relative to offered, and offered-not-running', async () => {
    render(<ReleasePage />);
    const funnel = within(await screen.findByRole('region', { name: 'Update funnel' }));
    for (const [label, value, pct] of [
      ['Offered', '800', '100%'],
      ['Downloads', '840', '100%'],
      ['Running', '520', '65%'],
      ['Failed', '208', '26%'],
    ]) {
      const bar = funnel.getByRole('meter', { name: label });
      expect(bar.getAttribute('aria-valuetext')).toBe(value);
      expect((bar.firstElementChild as HTMLElement).style.width).toBe(pct);
    }
    expect(funnel.getByText(/280 phones were offered it but don’t run it yet/)).toBeDefined();
  });

  test('an unknown release shows Not found', async () => {
    routes.set(`GET ${APP_URL}/releases/${ID}`, fail('not_found', 'No such release.'));
    render(<ReleasePage />);
    expect(await screen.findByText('Not found or no access')).toBeDefined();
  });
});
