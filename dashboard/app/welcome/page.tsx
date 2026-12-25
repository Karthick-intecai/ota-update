'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, errorText, fieldError } from '../../lib/api';

/** First run: name your organization (`POST /v1/orgs`); the user becomes its owner. */
export default function WelcomePage() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      await api('/v1/orgs', { method: 'POST', body: JSON.stringify({ name, slug }) });
      router.push('/');
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  const nameError = fieldError(error, 'name');
  const slugError = fieldError(error, 'slug');
  const formError = error !== undefined && !nameError && !slugError ? errorText(error) : undefined;

  return (
    <main>
      <h1>Name your organization</h1>
      <form onSubmit={onSubmit}>
        <p>
          <label htmlFor="name">Organization name</label>
          <br />
          <input
            id="name"
            autoComplete="organization"
            required
            maxLength={100}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? 'name-error' : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {nameError && (
            <>
              <br />
              <span id="name-error">{nameError}</span>
            </>
          )}
        </p>
        <p>
          <label htmlFor="slug">Slug</label>
          <br />
          <input
            id="slug"
            autoComplete="off"
            required
            aria-invalid={slugError ? true : undefined}
            aria-describedby={slugError ? 'slug-hint slug-error' : 'slug-hint'}
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
          />
          <br />
          <small id="slug-hint">
            Used in URLs: 3 to 40 lowercase letters, digits and hyphens, not starting or ending with
            a hyphen.
          </small>
          {slugError && (
            <>
              <br />
              <span id="slug-error">{slugError}</span>
            </>
          )}
        </p>
        {formError && <p role="alert">{formError}</p>}
        <button type="submit" disabled={busy}>
          Create organization
        </button>
      </form>
    </main>
  );
}
