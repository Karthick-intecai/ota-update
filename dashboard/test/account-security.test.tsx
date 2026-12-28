import { calls, fail, ME, routes } from './setup-mocks';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const tf = vi.hoisted(() => ({
  enable: vi.fn(),
  verifyTotp: vi.fn(),
  generateBackupCodes: vi.fn(),
  disable: vi.fn(),
}));
vi.mock('../lib/auth-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/auth-client')>()),
  authClient: { twoFactor: tf, signOut: vi.fn() },
}));
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') },
}));

import AccountSecurityPage from '../app/account/security/page';

const CODES = Array.from({ length: 10 }, (_, i) => `code-${i}`);
const URI = 'otpauth://totp/OTA:owner@acme.example?secret=JBSWY3DPEHPK3PXP&issuer=OTA';

function signedIn(twoFactorEnabled: boolean, hasPassword = false) {
  routes.set('GET /v1/me', {
    ...ME,
    user: {
      ...ME.user,
      emailVerified: true,
      twoFactorEnabled,
      twoFactorPrompted: true,
      hasPassword,
    },
  });
}

describe('/account/security', () => {
  test('2FA off: shows Off and a "Set up two-factor" button', async () => {
    signedIn(false);
    render(<AccountSecurityPage />);
    expect(await screen.findByText('Off')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up two-factor' })).toBeTruthy();
  });

  test('setup: QR and key, a code shows 10 backup codes, Finish waits for "I saved these codes"', async () => {
    signedIn(false);
    tf.enable.mockResolvedValue({ data: { totpURI: URI, backupCodes: CODES }, error: null });
    tf.verifyTotp.mockResolvedValue({ data: { token: 't' }, error: null });
    render(<AccountSecurityPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up two-factor' }));

    const qr = await screen.findByAltText('QR code for your authenticator app');
    expect(qr.getAttribute('src')).toBe('data:image/png;base64,QR');
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    expect(tf.enable).toHaveBeenCalledWith({});

    fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('code-0')).toBeTruthy();
    expect(screen.getAllByText(/^code-\d$/)).toHaveLength(10);
    expect(tf.verifyTotp).toHaveBeenCalledWith({ code: '123456' });

    const finish = screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I saved these codes'));
    expect(finish.disabled).toBe(false);
    fireEvent.click(finish);
    expect(await screen.findByText('On')).toBeTruthy();
  });

  test('a wrong code shows the error and stays on the code step', async () => {
    signedIn(false);
    tf.enable.mockResolvedValue({ data: { totpURI: URI, backupCodes: CODES }, error: null });
    tf.verifyTotp.mockResolvedValue({ data: null, error: { message: 'Invalid code' } });
    render(<AccountSecurityPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up two-factor' }));
    fireEvent.change(await screen.findByLabelText('6-digit code'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Invalid code');
    expect(screen.getByLabelText('6-digit code')).toBeTruthy();
    expect(screen.queryByText('code-0')).toBeNull();
  });

  test('2FA on: new backup codes, and Turn off after confirming', async () => {
    signedIn(true);
    tf.generateBackupCodes.mockResolvedValue({ data: { backupCodes: CODES }, error: null });
    tf.disable.mockResolvedValue({ data: { status: true }, error: null });
    render(<AccountSecurityPage />);
    expect(await screen.findByText('On')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create new backup codes' }));
    expect(await screen.findByText('code-9')).toBeTruthy();
    expect(tf.generateBackupCodes).toHaveBeenCalledWith({});

    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off two-factor' }));
    await waitFor(() => expect(tf.disable).toHaveBeenCalledWith({}));
    expect(await screen.findByText('Off')).toBeTruthy();
  });

  test('"Forget trusted devices" calls the API and says how many', async () => {
    signedIn(true);
    routes.set('POST /v1/me/trusted-devices/forget', { forgotten: 2 });
    render(<AccountSecurityPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Forget trusted devices' }));
    expect(await screen.findByText('Forgot 2 devices.')).toBeTruthy();
    expect(
      calls.some((c) => c.method === 'POST' && c.path === '/v1/me/trusted-devices/forget'),
    ).toBe(true);
  });

  test('reauth_required shows a sign-in-again link back to this page', async () => {
    signedIn(true);
    routes.set(
      'POST /v1/me/trusted-devices/forget',
      fail('reauth_required', 'Sign in again to continue.'),
    );
    tf.generateBackupCodes.mockResolvedValue({
      data: null,
      error: { error: { code: 'reauth_required', message: 'Sign in again to continue.' } },
    });
    render(<AccountSecurityPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create new backup codes' }));
    const link = await screen.findByRole('link', { name: 'Sign in again' });
    expect(link.getAttribute('href')).toBe('/sign-in?next=%2Faccount%2Fsecurity');
  });
});

describe('/account/security for an account with a password', () => {
  test('setup asks for the current password and sends it', async () => {
    signedIn(false, true);
    tf.enable.mockResolvedValue({ data: { totpURI: URI, backupCodes: CODES }, error: null });
    render(<AccountSecurityPage />);
    const setUp = await screen.findByRole('button', { name: 'Set up two-factor' });
    expect((setUp as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'my password' },
    });
    fireEvent.click(setUp);
    await screen.findByAltText('QR code for your authenticator app');
    expect(tf.enable).toHaveBeenCalledWith({ password: 'my password' });
  });

  test('new backup codes and turning off send the password', async () => {
    signedIn(true, true);
    tf.generateBackupCodes.mockResolvedValue({ data: { backupCodes: CODES }, error: null });
    tf.disable.mockResolvedValue({ data: { status: true }, error: null });
    render(<AccountSecurityPage />);
    fireEvent.change(await screen.findByLabelText('Current password'), {
      target: { value: 'my password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create new backup codes' }));
    await waitFor(() =>
      expect(tf.generateBackupCodes).toHaveBeenCalledWith({ password: 'my password' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off two-factor' }));
    await waitFor(() => expect(tf.disable).toHaveBeenCalledWith({ password: 'my password' }));
  });

  test('a Google/GitHub-only account sees no password field', async () => {
    signedIn(true, false);
    render(<AccountSecurityPage />);
    await screen.findByText('On');
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });
});
