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
import { execFile, execFileSync } from 'node:child_process';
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

/** GET through the sf CLI's own auth (`sf api request rest --include`): status, type, body. */
function viaCli(alias, pathAndQuery) {
  return new Promise((resolve, reject) => {
    execFile('sf', ['api', 'request', 'rest', pathAndQuery, '-o', alias, '--include'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout?.length) return reject(err);
      // Status line, then `Name: value` header lines; the body starts at the first other line
      // (some sf versions print no blank line between headers and body).
      const lines = stdout.toString('utf8').split(/\r?\n/);
      const status = Number(lines[0]?.match(/^HTTP\/[\d.]+ (\d{3})/)?.[1] ?? 502);
      let i = 1;
      while (i < lines.length && /^[A-Za-z0-9-]+:\s/.test(lines[i])) i++;
      const head = lines.slice(1, i).join('\n');
      const type = head.match(/^content-type:\s*(.+)$/im)?.[1]?.trim() ?? 'application/json';
      const body = lines.slice(i).join('\n').replace(/^\s*\n/, '');
      resolve({ status, type, body });
    });
  });
}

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
      if (!org.viaCli) {
        const upstream = await fetch(org.instanceUrl + m[2] + url.search, {
          headers: { Authorization: `Bearer ${org.token}`, Accept: 'application/json' },
        });
        // Newer sf CLI versions print a masked access token: switch this org to `sf api request rest`.
        if (upstream.status !== 401) {
          res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' });
          res.end(Buffer.from(await upstream.arrayBuffer()));
          return;
        }
        org.viaCli = true;
        console.log(`↻ ${org.alias}: erişim anahtarı geçersiz, istekler sf CLI üzerinden gidecek`);
      }
      const { status, type, body } = await viaCli(org.alias, m[2] + url.search);
      res.writeHead(status, { 'Content-Type': type }).end(body);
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
