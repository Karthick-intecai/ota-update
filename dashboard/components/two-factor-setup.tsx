'use client';

import QRCode from 'qrcode';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { authClient } from '../lib/auth-client';
import { Button, ErrorText, inputClass } from './ui';

/** The key an authenticator app reads, from the `otpauth://` URI, for typing it in by hand. */
function secretOf(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? '';
  } catch {
    return '';
  }
}

/**
 * Ten backup codes, with Copy and Download. Shown once, when two-factor is set up or new codes are
 * made: the server keeps only their hashes.
 */
export function BackupCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  const text = `${codes.join('\n')}\n`;
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ota-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-zinc-700">
        Each code works once, if you lose your phone. Keep them somewhere safe, like a password
        manager. You won’t see them again.
      </p>
      <ul className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-50 p-3 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          onClick={() => {
            void navigator.clipboard?.writeText(text);
            setCopied(true);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button onClick={download}>Download codes</Button>
      </div>
    </div>
  );
}

type Step =
  { kind: 'scan'; uri: string; codes: string[]; qr: string } | { kind: 'codes'; codes: string[] };

/**
 * Turning two-factor on: scan the QR code (or type the key), confirm one code from the app, then
 * save the 10 backup codes. Errors go to `onError` (the page shows "sign in again" for
 * `reauth_required`).
 */
export function TwoFactorSetup({
  password,
  onDone,
  onError,
}: {
  /** The current password, for accounts that have one. */
  password?: string;
  onDone: () => void;
  onError: (e: unknown) => void;
}) {
  const [step, setStep] = useState<Step>();
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const codeId = useId();
  const savedId = useId();

  useEffect(() => {
    let live = true;
    void (async () => {
      const { data, error } = await authClient.twoFactor.enable(password ? { password } : {});
      if (!live) return;
      if (error || !data || !('totpURI' in data)) return onError(error);
      const qr = await QRCode.toDataURL(data.totpURI);
      if (live) setStep({ kind: 'scan', uri: data.totpURI, codes: data.backupCodes, qr });
    })();
    return () => {
      live = false;
    };
    // Runs once: each call makes a new secret.
  }, []);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step?.kind !== 'scan') return;
    setBusy(true);
    setError(undefined);
    const { error } = await authClient.twoFactor.verifyTotp({ code: code.trim() });
    setBusy(false);
    if (error) return setError(error);
    setStep({ kind: 'codes', codes: step.codes });
  }

  if (!step) return <p className="text-zinc-600">Preparing…</p>;

  if (step.kind === 'scan') {
    return (
      <form onSubmit={confirm} className="flex flex-col gap-4">
        <p className="text-zinc-700">
          1. Scan this QR code with an authenticator app (Google Authenticator, Microsoft
          Authenticator, Authy, 1Password).
        </p>
        <img src={step.qr} alt="QR code for your authenticator app" width={180} height={180} />
        <p className="text-sm text-zinc-600">
          Can’t scan? Enter this key in the app:{' '}
          <code className="rounded bg-zinc-100 px-1.5 font-mono">{secretOf(step.uri)}</code>
        </p>
        <label htmlFor={codeId} className="font-medium">
          2. Enter the 6-digit code from the app
        </label>
        <input
          id={codeId}
          aria-label="6-digit code"
          className={`${inputClass} w-40`}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <ErrorText error={error} />
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            Confirm
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="font-medium">3. Save your backup codes</p>
      <BackupCodes codes={step.codes} />
      <label htmlFor={savedId} className="flex items-center gap-2">
        <input
          id={savedId}
          type="checkbox"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        I saved these codes
      </label>
      <div>
        <Button variant="primary" disabled={!saved} onClick={onDone}>
          Finish
        </Button>
      </div>
    </div>
  );
}
