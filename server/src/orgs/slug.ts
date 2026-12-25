import { ApiError } from '../http/api-error';

/** 3–40 characters: lowercase letters, digits and hyphens, no hyphen first or last. */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

/** Slugs that would clash with dashboard or API paths. */
const RESERVED = new Set(['api', 'v1', 'new', 'settings', 'admin', 'auth', 'me', 'orgs']);

/**
 * Returns `s` when it is a valid organization, project or app slug; otherwise throws
 * `422 validation_failed` with the problem on the `slug` field.
 */
export function validateSlug(s: string): string {
  const problem = !SLUG.test(s)
    ? 'Use 3–40 lowercase letters, digits and hyphens, not starting or ending with a hyphen.'
    : RESERVED.has(s)
      ? 'This slug is reserved.'
      : undefined;
  if (problem) {
    throw new ApiError('validation_failed', 422, 'The request is not valid.', [
      { path: 'slug', message: problem },
    ]);
  }
  return s;
}
