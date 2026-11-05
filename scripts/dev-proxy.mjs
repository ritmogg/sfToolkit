#!/usr/bin/env node
// Development harness: serves the extension UI on localhost and proxies read-only
// API calls to orgs authorised in the sf CLI, so pages can be tried without Chrome.
//
//   node scripts/dev-proxy.mjs devOrg1 dev-hub2
//   open http://127.0.0.1:8765/src/app.html?dev=1
//
// Access tokens stay in memory; only GET requests are forwarded.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 8765);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml' };

const aliases = process.argv.slice(2);
if (!aliases.length) {
  console.error('Kullanım: node scripts/dev-proxy.mjs <sf-alias> [<sf-alias> ...]');
  process.exit(1);
}

const orgs = new Map();
for (const alias of aliases) {
  const out = JSON.parse(execFileSync('sf', ['org', 'display', '-o', alias, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  const r = out.result;
  orgs.set(alias, { alias, orgId: r.id, instanceUrl: r.instanceUrl, token: r.accessToken });
  console.log(`✓ ${alias} → ${r.instanceUrl}`);
}

const sessions = () => [...orgs.values()].map((o) => ({
  orgId: o.orgId,
  apiHost: new URL(o.instanceUrl).host,
  sid: 'dev-proxy',
  base: `http://127.0.0.1:${PORT}/proxy/${o.alias}`,
}));

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method !== 'GET') {
      res.writeHead(405).end('Sadece GET');
      return;
    }
    if (url.pathname === '/dev/sessions.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(sessions()));
      return;
    }
    const m = url.pathname.match(/^\/proxy\/([^/]+)(\/.*)$/);
    if (m) {
      const org = orgs.get(m[1]);
      if (!org) return res.writeHead(404).end();
      const upstream = await fetch(org.instanceUrl + m[2] + url.search, {
        headers: { Authorization: `Bearer ${org.token}`, Accept: 'application/json' },
      });
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' });
      res.end(Buffer.from(await upstream.arrayBuffer()));
      return;
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT)) return res.writeHead(403).end();
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch (err) {
    res.writeHead(err.code === 'ENOENT' ? 404 : 500).end(String(err.message));
  }
}).listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/src/app.html?dev=1`));
