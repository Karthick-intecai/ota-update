// Phase 2.4 device run: the browser half of `ota login`, for a throwaway test user.
//   node poc/expo-e2e/session.ts signup <email>          → prints a session cookie (signed up, verified, signed in)
//   node poc/expo-e2e/session.ts approve <cookie> <code> → approves an `ota login` user code
//   node poc/expo-e2e/session.ts org <cookie> <org> <project> → creates an org and a project
// Everything else in the run goes through the `ota` CLI.
const API = process.env.OTA_API ?? 'http://localhost:4000';
const MAILPIT = process.env.MAILPIT ?? 'http://localhost:8025';
const DASHBOARD = process.env.OTA_DASHBOARD ?? 'http://localhost:3000';

async function call(method: string, url: string, cookie?: string, body?: unknown): Promise<Response> {
  const res = await fetch(`${API}${url}`, {
    method,
    redirect: 'manual',
    headers: {
      origin: DASHBOARD,
      ...(cookie && { cookie }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status >= 400) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
  return res;
}

async function verificationLink(email: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=to:${email}`)).json()) as {
      messages: { ID: string }[];
    };
    if (list.messages.length) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0]!.ID}`)).json()) as { Text: string };
      const link = /https?:\/\/\S*verify-email\S*/.exec(msg.Text)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no verification email for ${email}`);
}

const [cmd, a, b, c, d, e] = process.argv.slice(2);
if (cmd === 'signup' && a) {
  const password = 'e2e-password-123';
  await call('POST', '/api/auth/sign-up/email', undefined, { email: a, password, name: 'E2E' });
  await fetch(await verificationLink(a), { redirect: 'manual' });
  const res = await call('POST', '/api/auth/sign-in/email', undefined, { email: a, password });
  console.log(res.headers.getSetCookie().map((x) => x.split(';')[0]).join('; '));
} else if (cmd === 'approve' && a && b) {
  await call('POST', '/v1/device/approve', a, { user_code: b, decision: 'approve' });
} else if (cmd === 'org' && a && b && c) {
  await call('POST', '/v1/orgs', a, { name: b, slug: b });
  await call('POST', `/v1/orgs/${b}/projects`, a, { name: c, slug: c });
} else if (cmd === 'ingest-key' && a && b && c && d) {
  // Phase 3.1: the app's crash-reporting key.
  const app = (await (await call('GET', `/v1/orgs/${b}/projects/${c}/apps/${d}`, a)).json()) as { ingestKey: string };
  console.log(app.ingestKey);
} else if (cmd === 'events' && a && b && c && d) {
  // Phase 3.1: the app's recent events as JSON lines (optional type filter).
  const q = e ? `?type=${e}` : '';
  const page = (await (await call('GET', `/v1/orgs/${b}/projects/${c}/apps/${d}/events${q}`, a)).json()) as {
    items: unknown[];
  };
  for (const item of page.items) console.log(JSON.stringify(item));
} else {
  process.stderr.write(
    'usage: session.ts signup <email> | approve <cookie> <code> | org <cookie> <org> <project> | ingest-key <cookie> <org> <project> <app> | events <cookie> <org> <project> <app> [type]\n',
  );
  process.exit(2);
}
