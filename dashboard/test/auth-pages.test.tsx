import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// next/navigation: the router, the query string and the route parameters each test sets.
const nav = vi.hoisted(() => ({
  push: vi.fn(),
  search: new URLSearchParams(),
  params: {} as Record<string, string>,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push }),
  useSearchParams: () => nav.search,
  useParams: () => nav.params,
}));

// The Better Auth client the pages call. The real module still loads (for the options test),
// against a mocked createAuthClient.
const auth = vi.hoisted(() => ({
  signIn: { email: vi.fn(), social: vi.fn() },
  signUp: { email: vi.fn() },
  twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() },
  sendVerificationEmail: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  signOut: vi.fn(),
}));
/** The options of every `createAuthClient` call, kept across `vi.clearAllMocks()`. */
const authClientOptions = vi.hoisted(() => [] as unknown[]);
vi.mock('better-auth/react', () => ({
  createAuthClient: (options: unknown) => {
    authClientOptions.push(options);
    return {};
  },
}));
vi.mock('../lib/auth-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/auth-client')>()),
  authClient: auth,
}));

// Our API: `api` is mocked for the pages; the real one is tested at the bottom.
const api = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api,
}));

import { errorText } from '../lib/api';
import SignInPage from '../app/(auth)/sign-in/page';
import SignUpPage from '../app/(auth)/sign-up/page';
import VerifyEmailPage from '../app/(auth)/verify-email/page';
import ForgotPasswordPage from '../app/(auth)/forgot-password/page';
import ResetPasswordPage from '../app/(auth)/reset-password/page';
import TwoFactorPage from '../app/(auth)/two-factor/page';
import DevicePage from '../app/device/page';
import InvitePage from '../app/invite/[token]/page';
import WelcomePage from '../app/welcome/page';

const ORIGIN = window.location.origin;

/** A validation error body, as the API answers 422. */
function validationFailed(path: string, message: string) {
  return {
    error: {
      code: 'validation_failed',
      message: 'The request is not valid.',
      fields: [{ path, message }],
    },
  };
}

function type(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function click(name: RegExp | string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
  nav.search = new URLSearchParams();
  nav.params = {};
});
afterEach(cleanup);

describe('sign-in', () => {
  test('shows the Google and GitHub buttons only when /v1/auth/providers has them on', async () => {
    api.mockResolvedValue({ google: true, github: false, emailPassword: true });
    auth.signIn.social.mockResolvedValue({
      data: { url: 'https://accounts.example', redirect: true },
      error: null,
    });
    render(<SignInPage />);

    const google = await screen.findByRole('button', { name: 'Continue with Google' });
    expect(api).toHaveBeenCalledWith('/v1/auth/providers');
    expect(screen.queryByRole('button', { name: 'Continue with GitHub' })).toBeNull();

    fireEvent.click(google);
    expect(auth.signIn.social).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: `${ORIGIN}/`,
    });
  });

  test('shows both buttons when both providers are on', async () => {
    api.mockResolvedValue({ google: true, github: true, emailPassword: true });
    render(<SignInPage />);

    expect(await screen.findByRole('button', { name: 'Continue with GitHub' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDefined();
  });

  test('signs in with the normalized email and goes home', async () => {
    api.mockResolvedValue({ google: false, github: false, emailPassword: true });
    auth.signIn.email.mockResolvedValue({ data: { redirect: false, token: 't' }, error: null });
    render(<SignInPage />);

    type('Email', ' User@Example.COM ');
    type('Password', 'correct horse battery');
    click('Sign in');

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(auth.signIn.email).toHaveBeenCalledWith({
      email: 'user@example.com',
      password: 'correct horse battery',
    });
  });

  test('a twoFactorRedirect answer keeps next for after the code', async () => {
    window.history.replaceState(null, '', '/sign-in?next=%2Finvite%2Fx');
    api.mockResolvedValue({ google: false, github: false, emailPassword: true });
    auth.signIn.email.mockResolvedValue({
      data: { twoFactorRedirect: true, twoFactorMethods: ['totp'] },
      error: null,
    });
    render(<SignInPage />);
    type('Email', 'user@example.com');
    type('Password', 'correct horse battery');
    click('Sign in');
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/two-factor?next=%2Finvite%2Fx'));
    window.history.replaceState(null, '', '/');
  });

  test('a twoFactorRedirect answer goes to /two-factor', async () => {
    api.mockResolvedValue({ google: false, github: false, emailPassword: true });
    auth.signIn.email.mockResolvedValue({
      data: { twoFactorRedirect: true, twoFactorMethods: ['totp'] },
      error: null,
    });
    render(<SignInPage />);

    type('Email', 'user@example.com');
    type('Password', 'correct horse battery');
    click('Sign in');

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/two-factor'));
    expect(nav.push).toHaveBeenCalledTimes(1);
  });

  test('an error shows its text and stays', async () => {
    api.mockResolvedValue({ google: false, github: false, emailPassword: true });
    auth.signIn.email.mockResolvedValue({
      data: null,
      error: {
        status: 429,
        statusText: 'Too Many Requests',
        error: { code: 'rate_limited', message: 'Too many sign-in attempts. Try again later.' },
      },
    });
    render(<SignInPage />);

    type('Email', 'user@example.com');
    type('Password', 'wrong password');
    click('Sign in');

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many sign-in attempts. Try again later.',
    );
    expect(nav.push).not.toHaveBeenCalled();
  });
});

describe('sign-up', () => {
  test('signs up with the normalized email and asks to check the inbox', async () => {
    auth.signUp.email.mockResolvedValue({ data: { token: null }, error: null });
    render(<SignUpPage />);

    type('Name', 'Ada');
    type('Email', ' Ada@Example.COM ');
    type('Password', 'correct horse battery');
    click('Sign up');

    expect(await screen.findByText(/check your inbox/i)).toBeDefined();
    expect(auth.signUp.email).toHaveBeenCalledWith({
      name: 'Ada',
      email: 'ada@example.com',
      password: 'correct horse battery',
      callbackURL: `${ORIGIN}/verify-email?verified=1`,
    });
  });

  test('rejects a 9-character password before submitting', async () => {
    render(<SignUpPage />);

    type('Name', 'Ada');
    type('Email', 'ada@example.com');
    type('Password', '123456789');
    click('Sign up');

    expect((await screen.findByRole('alert')).textContent).toBe('Use 10 to 128 characters.');
    expect(auth.signUp.email).not.toHaveBeenCalled();
  });
});

describe('verify-email', () => {
  test('after the emailed link, says the email is verified', () => {
    nav.search = new URLSearchParams('verified=1');
    render(<VerifyEmailPage />);

    expect(screen.getByText(/your email is verified/i)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in');
  });

  test('an expired link says so and offers a new one', async () => {
    nav.search = new URLSearchParams('verified=1&error=TOKEN_EXPIRED');
    auth.sendVerificationEmail.mockResolvedValue({ data: { status: true }, error: null });
    render(<VerifyEmailPage />);

    expect(screen.getByRole('alert').textContent).toMatch(/expired/i);
    type('Email', ' Ada@Example.COM ');
    click('Send a new link');

    expect(await screen.findByText(/sent a new link/i)).toBeDefined();
    expect(auth.sendVerificationEmail).toHaveBeenCalledWith({
      email: 'ada@example.com',
      callbackURL: `${ORIGIN}/verify-email?verified=1`,
    });
  });
});

describe('forgot-password', () => {
  test('asks for a reset link back to /reset-password and answers the same either way', async () => {
    auth.requestPasswordReset.mockResolvedValue({ data: { status: true }, error: null });
    render(<ForgotPasswordPage />);

    type('Email', ' Ada@Example.COM ');
    click('Send reset link');

    expect(await screen.findByText(/if an account exists/i)).toBeDefined();
    expect(auth.requestPasswordReset).toHaveBeenCalledWith({
      email: 'ada@example.com',
      redirectTo: `${ORIGIN}/reset-password`,
    });
  });
});

describe('reset-password', () => {
  test('rejects a 9-character password before submitting', async () => {
    nav.search = new URLSearchParams('token=tok');
    render(<ResetPasswordPage />);

    type('New password', '123456789');
    click('Reset password');

    expect((await screen.findByRole('alert')).textContent).toBe('Use 10 to 128 characters.');
    expect(auth.resetPassword).not.toHaveBeenCalled();
  });

  test('sets the new password with the token from the link', async () => {
    nav.search = new URLSearchParams('token=tok');
    auth.resetPassword.mockResolvedValue({ data: { status: true }, error: null });
    render(<ResetPasswordPage />);

    type('New password', '1234567890');
    click('Reset password');

    expect(await screen.findByText(/your password is reset/i)).toBeDefined();
    expect(auth.resetPassword).toHaveBeenCalledWith({ newPassword: '1234567890', token: 'tok' });
  });

  test('a link Better Auth refused says it is invalid', () => {
    nav.search = new URLSearchParams('error=INVALID_TOKEN');
    render(<ResetPasswordPage />);

    expect(screen.getByRole('alert').textContent).toMatch(/invalid or has expired/i);
    expect(screen.queryByRole('button', { name: 'Reset password' })).toBeNull();
  });
});

describe('two-factor', () => {
  test('ticking "Trust this device for 30 days" sends trustDevice and returns to next', async () => {
    window.history.replaceState(null, '', '/two-factor?next=%2Finvite%2Fx');
    auth.twoFactor.verifyTotp.mockResolvedValue({ data: { token: 't' }, error: null });
    render(<TwoFactorPage />);
    type('Authenticator code', '123456');
    fireEvent.click(screen.getByLabelText('Trust this device for 30 days'));
    click('Verify');
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/invite/x'));
    expect(auth.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456', trustDevice: true });
    window.history.replaceState(null, '', '/');
  });

  test('a 6-digit code calls verifyTotp and goes home', async () => {
    auth.twoFactor.verifyTotp.mockResolvedValue({ data: { token: 't' }, error: null });
    render(<TwoFactorPage />);

    type('Authenticator code', '123456');
    click('Verify');

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(auth.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456' });
    expect(auth.twoFactor.verifyBackupCode).not.toHaveBeenCalled();
  });

  test('the backup-code switch calls verifyBackupCode instead', async () => {
    auth.twoFactor.verifyBackupCode.mockResolvedValue({ data: { token: 't' }, error: null });
    render(<TwoFactorPage />);

    click('Use a backup code');
    type('Backup code', 'Ab3dE-fG7hJ');
    click('Verify');

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(auth.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: 'Ab3dE-fG7hJ' });
    expect(auth.twoFactor.verifyTotp).not.toHaveBeenCalled();
  });

  test('an error shows its text and stays', async () => {
    auth.twoFactor.verifyTotp.mockResolvedValue({
      data: null,
      error: {
        status: 401,
        statusText: 'Unauthorized',
        code: 'INVALID_CODE',
        message: 'Invalid code',
      },
    });
    render(<TwoFactorPage />);

    type('Authenticator code', '000000');
    click('Verify');

    expect((await screen.findByRole('alert')).textContent).toBe('Invalid code');
    expect(nav.push).not.toHaveBeenCalled();
  });

  test("authClient sends cookies (credentials: 'include') and has the two-factor plugin", async () => {
    await import('../lib/auth-client');
    expect(authClientOptions).toEqual([
      expect.objectContaining({
        baseURL: 'http://localhost:4000',
        basePath: '/api/auth',
        fetchOptions: { credentials: 'include' },
        plugins: [expect.objectContaining({ id: 'two-factor' })],
      }),
    ]);
  });
});

// Better Auth's client answers `{ data, error }` only for an HTTP answer. A network failure, a CORS
// refusal or a server that is down rejects instead (better-fetch does a bare `await fetch`).
describe('a Better Auth call that rejects (server down, CORS)', () => {
  const offline = () => new TypeError('Failed to fetch');

  /** The alert shows the failure and the submit button can be pressed again. */
  async function expectRecovered(button: string) {
    expect((await screen.findByRole('alert')).textContent).toBe('Failed to fetch');
    const submit = screen.getByRole('button', { name: button }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(nav.push).not.toHaveBeenCalled();
  }

  test('two-factor: verifyTotp shows the error and enables Verify again', async () => {
    auth.twoFactor.verifyTotp.mockRejectedValue(offline());
    render(<TwoFactorPage />);

    type('Authenticator code', '123456');
    click('Verify');

    await expectRecovered('Verify');
  });

  test('two-factor: verifyBackupCode shows the error and enables Verify again', async () => {
    auth.twoFactor.verifyBackupCode.mockRejectedValue(offline());
    render(<TwoFactorPage />);

    click('Use a backup code');
    type('Backup code', 'Ab3dE-fG7hJ');
    click('Verify');

    await expectRecovered('Verify');
  });

  test('sign-in: signIn.email shows the error and enables Sign in again', async () => {
    api.mockResolvedValue({ google: false, github: false, emailPassword: true });
    auth.signIn.email.mockRejectedValue(offline());
    render(<SignInPage />);

    type('Email', 'user@example.com');
    type('Password', 'correct horse battery');
    click('Sign in');

    await expectRecovered('Sign in');
  });

  test('sign-in: signIn.social shows the error', async () => {
    api.mockResolvedValue({ google: true, github: false, emailPassword: true });
    auth.signIn.social.mockRejectedValue(offline());
    render(<SignInPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Failed to fetch');
  });

  test('sign-up: signUp.email shows the error and enables Sign up again', async () => {
    auth.signUp.email.mockRejectedValue(offline());
    render(<SignUpPage />);

    type('Name', 'Ada');
    type('Email', 'ada@example.com');
    type('Password', 'correct horse battery');
    click('Sign up');

    await expectRecovered('Sign up');
  });

  test('verify-email: sendVerificationEmail shows the error and enables the button again', async () => {
    auth.sendVerificationEmail.mockRejectedValue(offline());
    render(<VerifyEmailPage />);

    type('Email', 'ada@example.com');
    click('Send a new link');

    await expectRecovered('Send a new link');
  });

  test('forgot-password: requestPasswordReset shows the error and enables the button again', async () => {
    auth.requestPasswordReset.mockRejectedValue(offline());
    render(<ForgotPasswordPage />);

    type('Email', 'ada@example.com');
    click('Send reset link');

    await expectRecovered('Send reset link');
  });

  test('reset-password: resetPassword shows the error and enables the button again', async () => {
    nav.search = new URLSearchParams('token=tok');
    auth.resetPassword.mockRejectedValue(offline());
    render(<ResetPasswordPage />);

    type('New password', '1234567890');
    click('Reset password');

    await expectRecovered('Reset password');
  });
});

describe('device', () => {
  test('shows the code from ?user_code= and approves it', async () => {
    nav.search = new URLSearchParams('user_code=ABCD-EFGH');
    api.mockResolvedValue(undefined);
    render(<DevicePage />);

    expect(screen.getByText('ABCD-EFGH')).toBeDefined();
    click('Approve');

    expect(await screen.findByText(/approved/i)).toBeDefined();
    expect(api).toHaveBeenCalledWith('/v1/device/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code: 'ABCD-EFGH', decision: 'approve' }),
    });
  });

  test('denies it', async () => {
    nav.search = new URLSearchParams('user_code=ABCD-EFGH');
    api.mockResolvedValue(undefined);
    render(<DevicePage />);

    click('Deny');

    expect(await screen.findByText(/denied/i)).toBeDefined();
    expect(api).toHaveBeenCalledWith('/v1/device/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code: 'ABCD-EFGH', decision: 'deny' }),
    });
  });

  test('signed out, says to sign in first', async () => {
    nav.search = new URLSearchParams('user_code=ABCD-EFGH');
    api.mockRejectedValue({ error: { code: 'unauthenticated', message: 'Sign in first.' } });
    render(<DevicePage />);

    click('Approve');

    expect((await screen.findByRole('alert')).textContent).toBe('Sign in first.');
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in');
  });
});

describe('invite', () => {
  const preview = { orgName: 'Acme', role: 'developer', email: 'dev@example.com' };
  const unauthenticated = { error: { code: 'unauthenticated', message: 'Sign in first.' } };
  /** Answers the preview and `/v1/me` by path; `me` is a user's email, or an error to reject with. */
  function serve(me: string | object, accept?: object) {
    api.mockImplementation((path: string) => {
      if (path === '/v1/me') {
        return typeof me === 'string'
          ? Promise.resolve({ user: { id: 'u1', email: me, name: 'U' }, orgs: [] })
          : Promise.reject(me);
      }
      if (path.endsWith('/accept')) return Promise.resolve(accept);
      return Promise.resolve(preview);
    });
  }

  test('signed in as the invited email: shows the organization and role, and Accept posts accept', async () => {
    nav.params = { token: 'org.tok' };
    serve('Dev@Example.com', { org: { slug: 'acme', name: 'Acme' }, role: 'developer' });
    render(<InvitePage />);

    expect(await screen.findByText(/Acme/)).toBeDefined();
    expect(screen.getByText(/developer/)).toBeDefined();
    expect(api).toHaveBeenCalledWith('/v1/invitations/org.tok');
    await screen.findByRole('button', { name: 'Accept' });
    click('Accept');

    expect(await screen.findByText(/you joined acme/i)).toBeDefined();
    expect(api).toHaveBeenLastCalledWith('/v1/invitations/org.tok/accept', { method: 'POST' });
  });

  test('signed out: says which email to use, links to sign-in and back, and has no Accept', async () => {
    nav.params = { token: 'org.tok' };
    serve(unauthenticated);
    render(<InvitePage />);

    const signIn = await screen.findByRole('link', { name: /sign in as dev@example.com/i });
    expect(signIn.getAttribute('href')).toBe('/sign-in?next=%2Finvite%2Forg.tok');
    expect(screen.getByRole('link', { name: /create an account/i }).getAttribute('href')).toBe(
      '/sign-up',
    );
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  test('signed in as another account: names both emails, offers Sign out, and has no Accept', async () => {
    nav.params = { token: 'org.tok' };
    serve('owner@example.com');
    auth.signOut.mockResolvedValue({});
    render(<InvitePage />);

    expect(await screen.findByText(/signed in as owner@example\.com/i)).toBeDefined();
    expect(screen.getByText(/this invitation is for dev@example\.com/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    click('Sign out and switch account');

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/sign-in?next=%2Finvite%2Forg.tok'));
    expect(auth.signOut).toHaveBeenCalled();
  });

  test('an unknown, expired or replaced link shows the error and says only the newest email works', async () => {
    nav.params = { token: 'org.tok' };
    api.mockRejectedValue({ error: { code: 'not_found', message: 'No such invitation.' } });
    render(<InvitePage />);

    expect((await screen.findByRole('alert')).textContent).toBe('No such invitation.');
    expect(screen.getByText(/only the newest invitation email works/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });
});

describe('welcome', () => {
  test('creates the organization and goes home', async () => {
    api.mockResolvedValue({ slug: 'acme', name: 'Acme' });
    render(<WelcomePage />);

    type('Organization name', 'Acme');
    type('Slug', 'acme');
    click('Create organization');

    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(api).toHaveBeenCalledWith('/v1/orgs', {
      method: 'POST',
      body: JSON.stringify({ name: 'Acme', slug: 'acme' }),
    });
  });

  test('shows the slug error text from a 422', async () => {
    api.mockRejectedValue(validationFailed('slug', 'This slug is reserved.'));
    render(<WelcomePage />);

    type('Organization name', 'API team');
    type('Slug', 'api');
    click('Create organization');

    expect(await screen.findByText('This slug is reserved.')).toBeDefined();
    expect(screen.getByLabelText('Slug').getAttribute('aria-invalid')).toBe('true');
    expect(nav.push).not.toHaveBeenCalled();
  });
});

describe('api()', () => {
  async function realApi() {
    return (await vi.importActual<typeof import('../lib/api')>('../lib/api')).api;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("sends cookies (credentials: 'include') and JSON, and returns the JSON answer", async () => {
    const fetch = vi.fn(async () => Response.json({ slug: 'acme' }, { status: 201 }));
    vi.stubGlobal('fetch', fetch);

    const answer = await (await realApi())('/v1/orgs', { method: 'POST', body: '{"name":"Acme"}' });

    expect(answer).toEqual({ slug: 'acme' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:4000/v1/orgs');
    expect(init.credentials).toBe('include');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
  });

  test('sends no content type without a body, and a 204 is undefined', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    expect(await (await realApi())('/v1/invitations/t/accept', { method: 'POST' })).toBeUndefined();
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).has('content-type')).toBe(false);
  });

  test('throws the error body', async () => {
    const body = validationFailed('slug', 'This slug is reserved.');
    vi.stubGlobal('fetch', async () => Response.json(body, { status: 422 }));

    await expect((await realApi())('/v1/orgs')).rejects.toEqual(body);
  });

  test('an answer without an error body throws one naming the status', async () => {
    vi.stubGlobal('fetch', async () => new Response('Bad Gateway', { status: 502 }));

    const thrown = await (await realApi())('/v1/me').catch((e: unknown) => e);
    expect(errorText(thrown)).toBe('The server answered 502.');
  });
});
