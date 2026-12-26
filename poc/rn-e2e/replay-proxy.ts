// Phase 2.5 device run R4: a pass-through proxy in front of the server that can replay an old reply.
// The app is built against this proxy (default :4100 → :4000). It records every release reply of
// GET /v1/native/<app>/manifest by release id; after GET /__replay/arm?release=<id> it answers every
// manifest request with that recorded reply (a correctly signed, older release), until /__replay/off.
// Torture switches (poc/rn-e2e/torture.sh), standing in for POC 2's test-server switches:
//   /__fault?point=<FAULT_POINT>  served to a fault-injection build at GET /api/poc/fault ('' clears)
//   /__throttle?bps=<n>           file downloads (/v1/assets/…) sent at n bytes/s (0 = off)
//   /__corrupt?on=1               file downloads get one flipped byte (fails the engine's SHA-256)
//   node poc/rn-e2e/replay-proxy.ts
import http from 'node:http';

const TARGET = process.env.OTA_TARGET ?? 'http://localhost:4000';
const PORT = Number(process.env.OTA_PROXY_PORT ?? 4100);
const recorded = new Map<string, Buffer>();
let replay: { id: string; body: Buffer } | null = null;
let faultPoint = '';
let throttleBps = 0;
let corrupt = false;

const isManifest = (url: string) => /^\/v1\/native\/[^/]+\/manifest(\?|$)/.test(url);
const isAsset = (url: string) => url.startsWith('/v1/assets/');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

http
  .createServer(async (req, res) => {
    const url = req.url ?? '/';
    if (/^\/__(fault|throttle|corrupt)\b/.test(url)) {
      const u = new URL(url, 'http://proxy');
      if (u.pathname === '/__fault') faultPoint = u.searchParams.get('point') ?? '';
      if (u.pathname === '/__throttle') throttleBps = Number(u.searchParams.get('bps') ?? 0);
      if (u.pathname === '/__corrupt') corrupt = u.searchParams.get('on') === '1';
      console.log(`switches fault=${faultPoint || '-'} throttle=${throttleBps} corrupt=${corrupt}`);
      return void res.writeHead(200).end('ok\n');
    }
    if (url === '/api/poc/fault') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ point: faultPoint }));
    }
    if (url.startsWith('/__replay/')) {
      const u = new URL(url, 'http://proxy');
      if (u.pathname === '/__replay/arm') {
        const id = (u.searchParams.get('release') ?? '').toLowerCase();
        const body = recorded.get(id);
        if (!body) return void res.writeHead(404).end(`no recorded reply for ${id}\n`);
        replay = { id, body };
        console.log(`armed replay of ${id}`);
        return void res.writeHead(200).end('armed\n');
      }
      if (u.pathname === '/__replay/off') {
        replay = null;
        return void res.writeHead(200).end('off\n');
      }
      return void res.writeHead(404).end();
    }
    if (replay && isManifest(url)) {
      console.log(`REPLAY ${url} → ${replay.id}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(replay.body);
    }
    try {
      const up = await fetch(`${TARGET}${url}`, { method: req.method, headers: { accept: req.headers.accept ?? '*/*' } });
      const body = Buffer.from(await up.arrayBuffer());
      if (isManifest(url) && up.status === 200) {
        const env = JSON.parse(body.toString()) as { kind?: string; payload?: string };
        if (env.kind === 'release' && env.payload) {
          const id = String(JSON.parse(Buffer.from(env.payload, 'base64').toString()).id).toLowerCase();
          if (!recorded.has(id)) console.log(`recorded release ${id}`);
          recorded.set(id, body);
        }
      }
      console.log(`${req.method} ${url.split('?')[0]} → ${up.status}`);
      const headers: Record<string, string> = {};
      for (const h of ['content-type', 'cache-control']) {
        const v = up.headers.get(h);
        if (v) headers[h] = v;
      }
      if (isAsset(url) && up.status === 200 && corrupt && body.length > 0) body[body.length >> 1] ^= 0x01;
      res.writeHead(up.status, headers);
      if (isAsset(url) && throttleBps > 0) {
        const chunk = Math.max(1, Math.floor(throttleBps / 10));
        for (let i = 0; i < body.length && !res.destroyed; i += chunk) {
          res.write(body.subarray(i, i + chunk));
          await sleep(100);
        }
        return void res.end();
      }
      res.end(body);
    } catch (err) {
      res.writeHead(502).end(String(err));
    }
  })
  .listen(PORT, () => console.log(`replay proxy :${PORT} → ${TARGET}`));
