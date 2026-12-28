'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ConfirmDialog } from '../../../components/confirm-dialog';
import { BackupCodes, TwoFactorSetup } from '../../../components/two-factor-setup';
import { Button, Card, ErrorText, inputClass, PageTitle } from '../../../components/ui';
import { api, hasCode } from '../../../lib/api';
import { authClient } from '../../../lib/auth-client';
import { RequireSession, signInPath, useSession } from '../../../lib/session';

/** Your account's two-factor authentication and trusted devices (spec: two-factor, goal 2). */
export default function AccountSecurityPage() {
  return (
    <RequireSession>
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex min-h-14 max-w-[1100px] items-center px-6">
          <Link href="/">← Back to dashboard</Link>
        </div>
      </header>
      <main className="mx-auto flex max-w-[720px] flex-col gap-6 px-6 pt-8 pb-16">
        <PageTitle sub="Protect your account with a second step at sign-in.">
          Account security
        </PageTitle>
        <Security />
      </main>
    </RequireSession>
  );
}

function Security() {
  const me = useSession();
  const [enabled, setEnabled] = useState(me.user.twoFactorEnabled === true);
  const [settingUp, setSettingUp] = useState(false);
  const [codes, setCodes] = useState<string[]>();
  const [confirmOff, setConfirmOff] = useState(false);
  const [forgotten, setForgotten] = useState<number>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const needsPassword = me.user.hasPassword === true;
  const [password, setPassword] = useState('');
  /** What two-factor changes send: the password for accounts that have one. */
  const proof = needsPassword ? { password } : {};
  const missingPassword = needsPassword && password === '';

  /** Runs a change; a failure is shown (a stale sign-in as the "sign in again" link). */
  async function run(change: () => Promise<void>) {
    setError(undefined);
    setBusy(true);
    try {
      await change();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const newCodes = () =>
    run(async () => {
      const { data, error } = await authClient.twoFactor.generateBackupCodes(proof);
      if (error || !data) throw error;
      setCodes(data.backupCodes);
    });

  const turnOff = () =>
    run(async () => {
      setConfirmOff(false);
      const { error } = await authClient.twoFactor.disable(proof);
      if (error) throw error;
      setEnabled(false);
      setCodes(undefined);
    });

  const forget = () =>
    run(async () => {
      const { forgotten } = await api<{ forgotten: number }>('/v1/me/trusted-devices/forget', {
        method: 'POST',
      });
      setForgotten(forgotten);
    });

  return (
    <>
      {error !== undefined &&
        (hasCode(error, 'reauth_required') ? (
          <p role="alert" className="text-sm text-red-700">
            For your security, sign in again to change two-factor settings.{' '}
            <Link href={signInPath('/account/security')}>Sign in again</Link>
          </p>
        ) : (
          <ErrorText error={error} />
        ))}

      <Card className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-semibold">Two-factor authentication</h2>
            <p className="text-zinc-600">
              A code from an authenticator app at every sign-in, after your password or Google /
              GitHub.
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-sm font-medium ${
              enabled ? 'bg-green-50 text-green-800' : 'bg-zinc-100 text-zinc-700'
            }`}
          >
            {enabled ? 'On' : 'Off'}
          </span>
        </div>

        {needsPassword && !settingUp && (
          <label className="flex flex-col gap-1">
            <span className="font-medium">Current password</span>
            <input
              type="password"
              autoComplete="current-password"
              className={`${inputClass} max-w-xs`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {!enabled && !settingUp && (
          <div>
            <Button variant="primary" disabled={missingPassword} onClick={() => setSettingUp(true)}>
              Set up two-factor
            </Button>
          </div>
        )}
        {!enabled && settingUp && (
          <TwoFactorSetup
            password={needsPassword ? password : undefined}
            onDone={() => {
              setSettingUp(false);
              setEnabled(true);
            }}
            onError={(e) => {
              setSettingUp(false);
              setError(e ?? new Error('Could not start two-factor setup. Try again.'));
            }}
          />
        )}
        {enabled && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={newCodes} disabled={busy || missingPassword}>
              Create new backup codes
            </Button>
            <Button
              variant="danger"
              onClick={() => setConfirmOff(true)}
              disabled={busy || missingPassword}
            >
              Turn off
            </Button>
          </div>
        )}
        {enabled && codes && <BackupCodes codes={codes} />}
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Trusted devices</h2>
        <p className="text-zinc-600">
          Browsers where you ticked “Trust this device for 30 days” skip the code. Forget them if
          you lost a laptop or used a shared computer.
        </p>
        <div>
          <Button onClick={forget} disabled={busy}>
            Forget trusted devices
          </Button>
        </div>
        {forgotten !== undefined && (
          <p className="text-zinc-700">
            Forgot {forgotten} {forgotten === 1 ? 'device' : 'devices'}.
          </p>
        )}
      </Card>

      {confirmOff && (
        <ConfirmDialog
          title="Turn off two-factor?"
          confirmLabel="Turn off two-factor"
          onConfirm={turnOff}
          onClose={() => setConfirmOff(false)}
        >
          Your account will be protected by your password (or Google / GitHub) only. Your backup
          codes and trusted devices stop working.
        </ConfirmDialog>
      )}
    </>
  );
}
