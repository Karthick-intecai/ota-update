/** The OTA server: our `/v1` API and Better Auth at `/api/auth`. */
export const API_URL = process.env.NEXT_PUBLIC_OTA_API_URL ?? 'http://localhost:4000';

export interface FieldError {
  path: string;
  message: string;
}

/** The server's error body (Global Constraints). */
export interface ApiErrorBody {
  error: { code: string; message: string; fields?: FieldError[] };
}

function isErrorBody(body: unknown): body is ApiErrorBody {
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return typeof error?.code === 'string' && typeof error.message === 'string';
}

/**
 * Calls the server with the browser's session cookie (`credentials: 'include'`) and returns the
 * JSON answer (`undefined` for 204). A body is sent as JSON. An error answer throws its error
 * body; one without such a body throws `{ error: { code: 'http_error', … } }` naming the status.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body != null && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(`${API_URL}${path}`, { ...init, headers, credentials: 'include' });
  const body: unknown =
    response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    throw isErrorBody(body)
      ? body
      : ({
          error: { code: 'http_error', message: `The server answered ${response.status}.` },
        } satisfies ApiErrorBody);
  }
  return body as T;
}

/**
 * The text to show for an error: an error thrown by `api` (or a Better Auth client error carrying
 * our body), a Better Auth client error (`{ code, message }`), or any `Error`.
 */
export function errorText(e: unknown): string {
  if (isErrorBody(e)) return e.error.message;
  const message = (e as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : 'Something went wrong. Try again.';
}

/** The message for field `path` of a `validation_failed` error, if it has one. */
export function fieldError(e: unknown, path: string): string | undefined {
  return isErrorBody(e) ? e.error.fields?.find((f) => f.path === path)?.message : undefined;
}

/** Whether `e` is an error with this code, e.g. `unauthenticated`. */
export function hasCode(e: unknown, code: string): boolean {
  return isErrorBody(e) && e.error.code === code;
}
