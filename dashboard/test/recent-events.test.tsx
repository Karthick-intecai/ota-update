import { calls, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { IngestKey } from '../components/ingest-key';
import { RecentEvents } from '../components/recent-events';
import { APP_URL } from './fixtures';

const EVENTS = `${APP_URL}/events`;
const event = (over: Record<string, unknown> = {}) => ({
  eventId: 'e1',
  type: 'crash',
  level: 'fatal',
  timestamp: '2026-12-30T10:00:00.000Z',
  platform: 'android',
  nativeVersion: '1.0.0',
  nativeBuild: '3',
  updateId: 'embedded',
  message: '',
  exceptionType: 'TypeError',
  exceptionValue: 'undefined is not a function',
  mechanism: 'js',
  ...over,
});

describe('RecentEvents', () => {
  test('a row shows time, type, message, platform, build and update', async () => {
    routes.set(`GET ${EVENTS}`, {
      items: [
        event(),
        event({
          eventId: 'e2',
          type: 'anr',
          updateId: 'b955b397-520d',
          message: 'Input dispatching timed out',
          exceptionType: '',
          exceptionValue: '',
        }),
      ],
      nextBefore: null,
    });
    render(<RecentEvents appUrl={APP_URL} />);
    const table = within(await screen.findByRole('table', { name: 'Recent events' }));
    expect(table.getByText('Crash')).toBeDefined();
    expect(table.getByText('TypeError: undefined is not a function')).toBeDefined();
    expect(table.getAllByText('Android')).toHaveLength(2);
    expect(table.getAllByText('1.0.0 (3)')).toHaveLength(2);
    expect(table.getByText('built-in')).toBeDefined();
    expect(table.getByText('b955b397')).toBeDefined();
    expect(table.getByText('ANR')).toBeDefined();
    expect(table.getByText('Input dispatching timed out')).toBeDefined();
  });

  test('no events: an empty state', async () => {
    routes.set(`GET ${EVENTS}`, { items: [], nextBefore: null });
    render(<RecentEvents appUrl={APP_URL} />);
    expect(await screen.findByText(/No events yet/)).toBeDefined();
  });

  test('"Load more" asks for older events', async () => {
    routes.set(`GET ${EVENTS}`, { items: [event()], nextBefore: '2026-12-30T10:00:00.000Z' });
    routes.set(`GET ${EVENTS}?before=${encodeURIComponent('2026-12-30T10:00:00.000Z')}`, {
      items: [event({ eventId: 'e0', type: 'error' })],
      nextBefore: null,
    });
    render(<RecentEvents appUrl={APP_URL} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Error')).toBeDefined();
  });
});

describe('IngestKey', () => {
  test('shows the key; Regenerate confirms, then calls the route', async () => {
    routes.set(`POST ${APP_URL}/ingest-key/regenerate`, { ingestKey: 'oik_new' });
    render(<IngestKey appUrl={APP_URL} ingestKey="oik_old" canEdit onChanged={() => undefined} />);
    expect(screen.getByText('oik_old')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Builds with the old key stop reporting\./)).toBeDefined();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    fireEvent.click(dialog.getByRole('button', { name: 'Regenerate key' }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'POST' && c.path === `${APP_URL}/ingest-key/regenerate`),
      ).toBe(true),
    );
    expect(await screen.findByText('oik_new')).toBeDefined();
  });

  test('without edit rights there is no Regenerate button', () => {
    render(
      <IngestKey
        appUrl={APP_URL}
        ingestKey="oik_old"
        canEdit={false}
        onChanged={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Regenerate' })).toBeNull();
  });
});
