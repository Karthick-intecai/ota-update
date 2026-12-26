import { randomBytes } from 'node:crypto';

/** One part of a `multipart/mixed` reply; its body is sent byte for byte. */
export interface MultipartPart {
  name: string;
  body: Buffer;
  headers?: Record<string, string>;
}

/**
 * Encodes Expo Updates v1 multipart parts (JSON parts with CRLF framing, as POC 1). The boundary
 * is random and re-drawn if it appears in any body, so a body can never end a part early.
 */
export function encodeMultipart(parts: MultipartPart[]): { body: Buffer; boundary: string } {
  let boundary: string;
  do {
    boundary = `ota-${randomBytes(12).toString('hex')}`;
  } while (parts.some((p) => p.body.includes(boundary)));
  const chunks: Buffer[] = [];
  for (const p of parts) {
    const headers: Record<string, string> = {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `form-data; name="${p.name}"`,
      ...p.headers,
    };
    let head = `--${boundary}\r\n`;
    for (const [k, v] of Object.entries(headers)) head += `${k}: ${v}\r\n`;
    chunks.push(Buffer.from(`${head}\r\n`), p.body, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), boundary };
}
