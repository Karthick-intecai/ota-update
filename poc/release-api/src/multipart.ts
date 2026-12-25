import { randomBytes } from 'node:crypto';

export interface MultipartPart {
  name: string;
  contentType: string;
  body: string;
  headers?: Record<string, string>;
}

/** multipart/mixed encoding as POC 1's server wrote it (expo-updates protocol v1). */
export function encodeMultipart(parts: MultipartPart[]): { body: Buffer; boundary: string } {
  const boundary = `ota-${randomBytes(12).toString('hex')}`;
  const chunks: string[] = [];
  for (const p of parts) {
    const headers = {
      'content-disposition': `form-data; name="${p.name}"`,
      'content-type': p.contentType,
      ...p.headers,
    };
    chunks.push(`--${boundary}\r\n`);
    for (const [k, v] of Object.entries(headers)) chunks.push(`${k}: ${v}\r\n`);
    chunks.push(`\r\n${p.body}\r\n`);
  }
  chunks.push(`--${boundary}--\r\n`);
  return { body: Buffer.from(chunks.join(''), 'utf8'), boundary };
}
