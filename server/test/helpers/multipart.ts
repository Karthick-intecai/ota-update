export interface ParsedPart {
  name: string;
  headers: Record<string, string>;
  body: Buffer;
}

/** Parses a `multipart/mixed` body (tests only): each part's headers (lower-cased) and exact bytes. */
export function parseMultipart(body: Buffer, contentType: string): ParsedPart[] {
  const boundary = /boundary=([^;]+)/.exec(contentType)?.[1];
  if (!boundary) throw new Error(`no boundary in ${contentType}`);
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: ParsedPart[] = [];
  let pos = body.indexOf(delimiter);
  while (pos !== -1) {
    const start = pos + delimiter.length;
    if (body.subarray(start, start + 2).toString() === '--') break;
    const next = body.indexOf(delimiter, start);
    if (next === -1) throw new Error('unterminated multipart body');
    // Part = CRLF, headers, CRLF CRLF, body, CRLF, then the next delimiter.
    const part = body.subarray(start + 2, next - 2);
    const split = part.indexOf('\r\n\r\n');
    const headers: Record<string, string> = {};
    for (const line of part.subarray(0, split).toString().split('\r\n')) {
      const i = line.indexOf(':');
      headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const name = /name="([^"]+)"/.exec(headers['content-disposition'] ?? '')?.[1] ?? '';
    parts.push({ name, headers, body: part.subarray(split + 4) });
    pos = next;
  }
  return parts;
}
