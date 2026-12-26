import { calls, fail, nav, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import AppPage from '../app/o/[org]/p/[project]/a/[app]/page';
import { APP, APP_URL, deployment, release } from './fixtures';

const R1 = '3bced268-0000-4000-8000-000000000000';
const DEP = `${APP_URL}/environments/production/channels/default/deployments/android/1.0.0`;
const STAGING = `${APP_URL}/environments/staging/channels/beta/deployments/android/1.0.0`;

let deployments: ReturnType<typeof deployment>[];

beforeEach(() => {
  nav.params = { org: 'acme', project: 'shop', app: 'rn-app' };
  deployments = [
    deployment(),
    deployment({ environment: 'staging', channel: 'beta', paused: true, rolloutPercent: 25 }),
  ];
  routes.set(`GET ${APP_URL}`, APP);
  routes.set(`GET ${APP_URL}/deployments`, () => deployments);
  routes.set(`GET ${APP_URL}/releases`, { items: [release(R1)], nextCursor: null });
  routes.set(`GET ${APP_URL}/environments`, [
    { name: 'development', channels: [{ name: 'default' }] },
    { name: 'staging', channels: [{ name: 'default' }, { name: 'beta' }] },
    { name: 'production', channels: [{ name: 'default' }] },
  ]);
});

async function card(name: string) {
  const heading = await screen.findByRole('heading', { name });
  return heading.closest('article')!;
}

const mutations = () => calls.filter((c) => c.method !== 'GET');
const deploymentGets = () => calls.filter((c) => c.path === `${APP_URL}/deployments`).length;

describe('deployments panel', () => {
  test('a card shows the target, current release, rollout and state', async () => {
    render(<AppPage />);
    const prod = within(await card('production / default'));
    expect(prod.getByText('Android · runtime 1.0.0')).toBeDefined();
    expect(prod.getByRole('link', { name: '3bced268' })).toBeDefined();
    expect(prod.getByText(/Fix cart total/)).toBeDefined();
    expect(prod.getByText('50%')).toBeDefined();
    expect(prod.getByText('Live')).toBeDefined();
    expect(within(await card('staging / beta')).getByText('Paused')).toBeDefined();
  });

  test('a rolled-back deployment says so and offers no slider', async () => {
    deployments = [deployment({ rolledBackAt: '2026-12-26T11:00:00.000Z' })];
    render(<AppPage />);
    const prod = within(await card('production / default'));
    expect(prod.getByText('Rolled back')).toBeDefined();
    expect(prod.queryByRole('slider')).toBeNull();
  });

  test('moving the slider sends nothing; Apply sends one PATCH and refetches', async () => {
    routes.set(`PATCH ${DEP}`, {});
    render(<AppPage />);
    const prod = within(await card('production / default'));
    fireEvent.change(prod.getByRole('slider', { name: /Rollout/ }), { target: { value: '80' } });
    expect(mutations()).toEqual([]);
    expect(prod.getByText(/press Apply/)).toBeDefined();
    const before = deploymentGets();
    fireEvent.click(prod.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(mutations()).toEqual([{ method: 'PATCH', path: DEP, body: { rolloutPercent: 80 } }]),
    );
    await waitFor(() => expect(deploymentGets()).toBe(before + 1));
  });

  test('Pause and Resume send PATCH { paused }', async () => {
    routes.set(`PATCH ${DEP}`, {});
    routes.set(`PATCH ${STAGING}`, {});
    render(<AppPage />);
    fireEvent.click(
      within(await card('production / default')).getByRole('button', { name: 'Pause' }),
    );
    fireEvent.click(within(await card('staging / beta')).getByRole('button', { name: 'Resume' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'PATCH', path: DEP, body: { paused: true } },
        { method: 'PATCH', path: STAGING, body: { paused: false } },
      ]),
    );
  });

  test('rollback on staging asks to confirm, then posts', async () => {
    routes.set(`POST ${STAGING}/rollback`, {});
    render(<AppPage />);
    fireEvent.click(
      within(await card('staging / beta')).getByRole('button', { name: 'Rollback…' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Roll back staging / beta?' });
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'POST', path: `${STAGING}/rollback`, body: undefined },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('rollback on production needs the channel name typed', async () => {
    routes.set(`POST ${DEP}/rollback`, {});
    render(<AppPage />);
    fireEvent.click(
      within(await card('production / default')).getByRole('button', { name: 'Rollback…' }),
    );
    const dialog = within(screen.getByRole('dialog', { name: 'Roll back production / default?' }));
    const confirm = dialog.getByRole('button', { name: 'Roll back' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText(/to confirm/), { target: { value: 'defaul' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText(/to confirm/), { target: { value: 'default' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(mutations()).toHaveLength(1));
  });

  test('a 403 shows the server message on the card and changes nothing', async () => {
    routes.set(
      `POST ${DEP}/rollback`,
      fail('forbidden', 'Only admins and owners can change production.'),
    );
    render(<AppPage />);
    const prod = await card('production / default');
    fireEvent.click(within(prod).getByRole('button', { name: 'Rollback…' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/to confirm/), { target: { value: 'default' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Roll back' }));
    expect(
      await within(prod).findByText('Only admins and owners can change production.'),
    ).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(prod).getByText('Live')).toBeDefined();
  });

  test('Deploy… puts the release on the chosen environment and channel', async () => {
    routes.set(`PUT ${STAGING}`, {});
    render(<AppPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy…' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Deploy 3bced268' }));
    await dialog.findByRole('option', { name: 'staging / beta' });
    fireEvent.change(dialog.getByLabelText('Environment and channel'), {
      target: { value: 'staging/beta' },
    });
    fireEvent.change(dialog.getByLabelText('Rollout %'), { target: { value: '20' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Deploy' }));
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'PUT', path: STAGING, body: { releaseId: R1, rolloutPercent: 20 } },
      ]),
    );
  });

  test('Deploy… starts with no target; production needs the channel name typed', async () => {
    routes.set(`PUT ${DEP}`, {});
    render(<AppPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy…' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Deploy 3bced268' }));
    await dialog.findByRole('option', { name: 'production / default' });
    const deploy = dialog.getByRole('button', { name: 'Deploy' }) as HTMLButtonElement;
    expect((dialog.getByLabelText('Environment and channel') as HTMLSelectElement).value).toBe('');
    expect(deploy.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Environment and channel'), {
      target: { value: 'production/default' },
    });
    expect(deploy.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText(/to deploy to production/), {
      target: { value: 'default' },
    });
    expect(deploy.disabled).toBe(false);
    fireEvent.click(deploy);
    await waitFor(() =>
      expect(mutations()).toEqual([
        { method: 'PUT', path: DEP, body: { releaseId: R1, rolloutPercent: 100 } },
      ]),
    );
  });

  test('the dialog closes on Escape and keeps focus inside', async () => {
    render(<AppPage />);
    fireEvent.click(
      within(await card('staging / beta')).getByRole('button', { name: 'Rollback…' }),
    );
    const dialog = screen.getByRole('dialog');
    const buttons = within(dialog).getAllByRole('button');
    expect(dialog.contains(document.activeElement)).toBe(true);
    buttons[buttons.length - 1]!.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(buttons[0]);
    buttons[0]!.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
