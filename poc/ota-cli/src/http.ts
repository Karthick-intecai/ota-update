/** The release server's admin API, as the CLI uses it. */
export class AdminClient {
  private readonly server: string;
  private readonly token: string;

  constructor(server: string, token: string) {
    this.server = server;
    this.token = token;
  }

  private async call(method: string, p: string, body?: BodyInit, type?: string): Promise<Response> {
    const res = await fetch(`${this.server}${p}`, {
      method,
      body,
      headers: { authorization: `Bearer ${this.token}`, ...(type ? { 'content-type': type } : {}) },
    });
    if (res.status === 401) throw new Error(`${method} ${p}: unauthorized (check OTA_ADMIN_TOKEN)`);
    return res;
  }

  private static async fail(res: Response, what: string): Promise<never> {
    let detail = '';
    try {
      detail = ((await res.json()) as { error?: string }).error ?? '';
    } catch {
      /* no JSON body */
    }
    throw new Error(`${what}: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }

  async hasBlob(sha256: string): Promise<boolean> {
    const res = await this.call('HEAD', `/admin/blobs/${sha256}`);
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    return AdminClient.fail(res, `HEAD blob ${sha256}`);
  }

  async putBlob(sha256: string, bytes: Buffer): Promise<void> {
    const res = await this.call('PUT', `/admin/blobs/${sha256}`, new Uint8Array(bytes), 'application/octet-stream');
    if (res.status !== 204) await AdminClient.fail(res, `upload blob ${sha256}`);
  }

  async createRelease(app: string, body: unknown): Promise<string> {
    const res = await this.call('POST', `/admin/apps/${encodeURIComponent(app)}/releases`, JSON.stringify(body), 'application/json');
    if (res.status !== 201) await AdminClient.fail(res, 'create release');
    return ((await res.json()) as { id: string }).id;
  }

  async rollback(app: string, platform: string, runtimeId: string): Promise<string> {
    const res = await this.call(
      'POST',
      `/admin/apps/${encodeURIComponent(app)}/rollback`,
      JSON.stringify({ platform, runtimeId }),
      'application/json',
    );
    if (res.status !== 200) await AdminClient.fail(res, 'rollback');
    return ((await res.json()) as { rolledBackAt: string }).rolledBackAt;
  }
}
