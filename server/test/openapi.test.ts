import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs } from './helpers/db';
import { discoverRoutes } from './helpers/routes';
import { request } from './helpers/users';

interface Operation {
  parameters?: { name: string; in: string; required?: boolean; schema: Record<string, unknown> }[];
  requestBody?: { content: { 'application/json': { schema: Record<string, unknown> } } };
  responses: Record<string, unknown>;
  security?: unknown[];
}

interface Document {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, Operation>>;
}

let t: TestApp;
let doc: Document;

beforeAll(async () => {
  t = await startTestApp();
  const res = await request(t, '/v1/openapi.json');
  expect(res.status).toBe(200);
  doc = (await res.json()) as Document;
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

/** `/v1/orgs/:org/members/:userId` → `/v1/orgs/{org}/members/{userId}`. */
const openApiPath = (path: string) => path.replace(/:(\w+)/g, '{$1}');

describe('GET /v1/openapi.json', () => {
  test('is public, OpenAPI 3.1, and lists every /v1 route the app registers', () => {
    expect(doc.openapi).toMatch(/^3\.1\./);
    const routes = discoverRoutes(t.app).filter((r) => r.path.startsWith('/v1/'));
    expect(routes.length).toBeGreaterThan(30);
    const missing = routes.filter((r) => !doc.paths[openApiPath(r.path)]?.[r.method.toLowerCase()]);
    expect(missing.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(item)) {
        expect(Object.keys(op.responses).length, `${method} ${path}`).toBeGreaterThan(0);
      }
    }
  });

  test('operations carry the zod schemas of their bodies, queries and path parameters', () => {
    const changeRole = doc.paths['/v1/orgs/{org}/members/{userId}']!.patch!;
    expect(changeRole.parameters?.filter((p) => p.in === 'path').map((p) => p.name)).toEqual([
      'org',
      'userId',
    ]);
    const body = changeRole.requestBody!.content['application/json'].schema;
    expect(body).toMatchObject({
      type: 'object',
      properties: { role: { enum: ['owner', 'admin', 'developer', 'viewer'] } },
      required: ['role'],
      additionalProperties: false,
    });

    const auditEvents = doc.paths['/v1/orgs/{org}/audit-events']!.get!;
    const query = auditEvents.parameters!.filter((p) => p.in === 'query').map((p) => p.name);
    expect(query).toEqual(
      expect.arrayContaining(['action', 'actorId', 'targetType', 'targetId', 'since', 'until']),
    );
    expect(query).toEqual(expect.arrayContaining(['cursor', 'limit']));
    expect(auditEvents.parameters!.every((p) => p.in !== 'query' || p.required === false)).toBe(
      true,
    );
  });

  test('public routes need no credential; the rest name the session cookie or a bearer token', () => {
    expect(doc.paths['/v1/openapi.json']!.get!.security).toEqual([]);
    expect(doc.paths['/v1/me']!.get!.security).toEqual([{ session: [] }, { bearer: [] }]);
  });
});
