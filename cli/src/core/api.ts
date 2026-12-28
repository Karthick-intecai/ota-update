import { CliError } from './errors.js';

interface ErrorBody {
  error?: { code?: string; message?: string; fields?: { path: string; message: string }[] };
}

/** The server's API with a bearer token; errors become `CliError`s with the server's message. */
export class Api {
  readonly server: string;

  constructor(
    server: string,
    private readonly token?: string,
    private readonly source: 'env' | 'file' = 'file',
  ) {
    this.server = server.replace(/\/+$/, '');
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }
  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>('POST', path, body);
  }
  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PUT', path, body);
  }
  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PATCH', path, body);
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.server}${path}`, {
        method,
        headers: {
          ...(this.token && { authorization: `Bearer ${this.token}` }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new CliError(`Can't reach ${this.server}: ${(err as Error).message}`);
    }
    const text = await res.text();
    if (res.ok) {
      try {
        return (text ? JSON.parse(text) : undefined) as T;
      } catch {
        throw new CliError(
          `${this.server} answered ${path} with something that isn't JSON: is it the OTA server's URL?`,
        );
      }
    }
    if (res.status === 401) {
      throw new CliError(
        this.source === 'env'
          ? 'The server refused OTA_TOKEN (expired, revoked or wrong server). Check OTA_TOKEN.'
          : `Not logged in to ${this.server} (or the login expired). Run \`ota login\`.`,
      );
    }
    let parsed: ErrorBody = {};
    try {
      parsed = JSON.parse(text) as ErrorBody;
    } catch {
      // Not JSON: fall through to the status line.
    }
    const msg = parsed.error?.message ?? `${method} ${path} failed with ${res.status}`;
    const fields = parsed.error?.fields?.map((f) => `\n  ${f.path}: ${f.message}`).join('') ?? '';
    throw new CliError(`${msg}${fields}`, parsed.error?.code);
  }
}
