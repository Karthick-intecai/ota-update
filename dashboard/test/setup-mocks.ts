/**
 * Shared mocks for the dashboard page tests: next/navigation (router, path, route params) and our
 * `api()` boundary, answered per request by `routes`. Import this first in a test file.
 */
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import type { ApiErrorBody } from '../lib/api';

export const nav = {
  push: vi.fn(),
  replace: vi.fn(),
  pathname: '/',
  params: {} as Record<string, string>,
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => nav.pathname,
  useParams: () => nav.params,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('better-auth/react', () => ({ createAuthClient: () => ({ signOut: vi.fn() }) }));

type Handler = (init: RequestInit & { json?: unknown }) => unknown;

/** `METHOD /path` → answer (a value, or a function of the request); throw an ApiErrorBody to fail. */
export const routes = new Map<string, unknown>();
export const calls = [] as { method: string; path: string; body?: unknown }[];

export const apiMock = vi.fn(async (path: string, init: RequestInit = {}) => {
  const method = (init.method ?? 'GET').toUpperCase();
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, body });
  const key = `${method} ${path}`;
  if (!routes.has(key)) throw { error: { code: 'not_found', message: `No mock for ${key}` } };
  const answer = routes.get(key);
  const value =
    typeof answer === 'function' ? (answer as Handler)({ ...init, json: body }) : answer;
  return value instanceof Promise ? value : structuredClone(value);
});

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: apiMock,
}));

/** An answer that fails with the server's error body. */
export function fail(code: string, message: string, fields?: { path: string; message: string }[]) {
  return () => {
    throw { error: { code, message, ...(fields && { fields }) } } satisfies ApiErrorBody;
  };
}

export const ME = {
  user: {
    id: 'u1',
    email: 'owner@acme.example',
    name: 'Owner',
    emailVerified: true,
    twoFactorEnabled: true,
    twoFactorPrompted: true,
  },
  orgs: [
    { slug: 'zeta', name: 'Zeta', role: 'owner' },
    { slug: 'acme', name: 'Acme', role: 'owner' },
  ],
};

beforeEach(() => {
  routes.clear();
  calls.length = 0;
  nav.pathname = '/';
  nav.params = {};
  localStorage.clear();
  routes.set('GET /v1/me', ME);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
