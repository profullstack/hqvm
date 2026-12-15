// HTTP API + PWA + noVNC websocket proxy + MCP over HTTP, in one process.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getRequestListener } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as core from './core.ts';
import { ops, call } from './ops.ts';
import { configDir, ensureDirs } from './paths.ts';
import { buildMcp } from './mcp.ts';
import { localClient } from './client.ts';
import { VERSION } from './version.ts';
import * as connect from './connect.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The God Mode key: read, write, admin, delete. HQVM_KEY wins; else one is generated and kept at ~/.config/hqvm/key. */
export function serverKey(): string {
  if (process.env.HQVM_KEY) return process.env.HQVM_KEY;
  ensureDirs();
  const p = path.join(configDir(), 'key');
  if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
  const k = 'hqvm_' + crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(p, k + '\n', { mode: 0o600 });
  return k;
}
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.sh': 'text/plain; charset=utf-8' };
function pkgDir(pkg: string): string {
  // Walk up node_modules by hand: these packages have no "main", so require.resolve cannot find them.
  let d = here;
  for (;;) {
    const p = path.join(d, 'node_modules', pkg);
    if (fs.existsSync(path.join(p, 'package.json'))) return fs.realpathSync(p);
    const up = path.dirname(d);
    if (up === d) throw new Error(`cannot find ${pkg}: reinstall @profullstack/hqvm`);
    d = up;
  }
}
function sendFile(root: string, rel: string): Response | null {
  const p = path.normalize(path.join(root, rel));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return null;
  return new Response(fs.readFileSync(p), { headers: { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': rel.startsWith('vendor/') ? 'public, max-age=86400' : 'no-cache' } });
}

export interface ServeOpts { port?: number; host?: string; key?: string; quiet?: boolean }

export async function serve(o: ServeOpts = {}): Promise<{ server: http.Server; url: string; key: string; close: () => Promise<void> }> {
  const key = o.key || serverKey();
  const port = o.port ?? Number(process.env.HQVM_PORT || 7780);
  const hostName = o.host || process.env.HQVM_HOST || '127.0.0.1';
  const webRoot = path.resolve(here, '..', 'web');
  const vendors: Record<string, string> = { novnc: pkgDir('@novnc/novnc'), css: pkgDir('@profullstack/css'), charts: pkgDir('@profullstack/charts') };
  const sampler = new core.Sampler();
  const timer = setInterval(() => sampler.tick().catch(() => {}), 2000);
  timer.unref();
  const tickets = new Map<string, { name: string; exp: number }>();

  const app = new Hono();
  app.use('/api/*', cors({ origin: '*', allowHeaders: ['authorization', 'content-type'], allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], maxAge: 86400 }));
  app.onError((e, c) => {
    const msg = e.message || String(e);
    const status = /runs a minute|rate limit/i.test(msg) ? 429 : /^no VM named|not found/i.test(msg) ? 404 : e.name === 'ZodError' ? 400 : /already exists|is running|is not running|stop .* before/.test(msg) ? 409 : 500;
    return c.json({ error: e.name === 'ZodError' ? 'invalid arguments: ' + (e as any).issues.map((i: any) => `${i.path.join('.')}: ${i.message}`).join('; ') : msg }, status as any);
  });
  app.get('/api/health', (c) => c.json({ ok: true, name: 'hqvm', version: VERSION }));
  // Sign in with CoinPay (OAuth 2.1 + PKCE). The registered redirect is a loopback address, so this
  // works when the app is opened on the machine itself (browser or desktop app). The first account
  // to sign in on loopback becomes the owner; after that only that account (matched by sub) gets in.
  const pending = new Map<string, { verifier: string; redirectUri: string; exp: number }>();
  const loopback = (h: string) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h);
  app.get('/api/auth/status', (c) => {
    const cn = connect.connections();
    return c.json({ coinpay: { available: loopback(c.req.header('host') || ''), owner: cn.coinpay ? { name: cn.coinpay.name } : null }, w3bs: cn.w3bs });
  });
  app.get('/api/auth/coinpay/start', (c) => {
    const hostHeader = c.req.header('host') || '';
    if (!loopback(hostHeader)) return c.json({ error: 'Sign in with CoinPay works when you open hqvm on the machine itself (http://127.0.0.1). From another device, use the key.' }, 400);
    for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k);
    const { verifier, challenge } = connect.pkce();
    const state = crypto.randomBytes(16).toString('base64url');
    const redirectUri = `http://${hostHeader}/callback`;
    pending.set(state, { verifier, redirectUri, exp: Date.now() + 600_000 });
    return c.redirect(connect.authorizeUrl(redirectUri, state, challenge));
  });
  app.get('/callback', async (c) => {
    const fail = (msg: string) => c.redirect('/#signin_error=' + encodeURIComponent(msg));
    const p = pending.get(c.req.query('state') || '');
    if (c.req.query('error')) return fail(c.req.query('error_description') || c.req.query('error') || 'CoinPay sign-in was cancelled');
    if (!p || p.exp < Date.now() || !c.req.query('code')) return fail('That sign-in link expired. Try again.');
    pending.delete(c.req.query('state')!);
    try {
      await connect.finishCoinpay(c.req.query('code')!, p.verifier, p.redirectUri, { requireSub: connect.coinpayOwnerSub() ?? undefined });
      return c.redirect('/#key=' + key);
    } catch (e: any) { return fail(e.message || 'CoinPay sign-in failed'); }
  });
  app.use('/api/v1/*', async (c, next) => {
    const h = c.req.header('authorization') || '';
    const given = h.startsWith('Bearer ') ? h.slice(7) : c.req.query('key') || '';
    if (!given || !same(given, key)) return c.json({ error: 'unauthorized: send the hqvm key as "Authorization: Bearer <key>"' }, 401);
    await next();
  });
  const v1 = new Hono();
  v1.get('/ops', (c) => c.json(Object.entries(ops).map(([name, o]) => ({ name, description: o.description, write: o.write }))));
  // `on` runs the operation on a W3BS Fleet machine instead of this one.
  v1.post('/rpc', async (c) => { const b = await c.req.json(); return c.json({ result: b.on ? await call('fleet_call', { machine: b.on, op: b.op, args: b.args }) : await call(b.op, b.args) }); });
  v1.get('/host', async (c) => c.json(await core.host()));
  v1.get('/stats', async (c) => c.json({ host: await core.host(), history: Object.fromEntries(sampler.history) }));
  v1.get('/vms', async (c) => c.json(await core.list()));
  v1.post('/vms', async (c) => c.json(await call('create', await c.req.json()), 201));
  v1.get('/vms/:name', async (c) => c.json(await core.get({ name: c.req.param('name') })));
  v1.patch('/vms/:name', async (c) => c.json(await call('update', { ...(await c.req.json()), name: c.req.param('name') })));
  v1.delete('/vms/:name', async (c) => c.json(await core.remove({ name: c.req.param('name'), force: c.req.query('force') === '1' || c.req.query('force') === 'true' })));
  v1.get('/vms/:name/screenshot.png', async (c) => {
    const s = await core.screenshot({ name: c.req.param('name') });
    return new Response(Buffer.from(s.base64, 'base64'), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } });
  });
  v1.get('/vms/:name/stats', (c) => c.json(sampler.history.get(c.req.param('name')) ?? []));
  v1.get('/vms/:name/snapshots', async (c) => c.json(await core.snapshots({ name: c.req.param('name') })));
  v1.post('/vms/:name/console', (c) => {
    const name = c.req.param('name');
    core.vncSocket(name);
    const t = crypto.randomBytes(18).toString('hex');
    tickets.set(t, { name, exp: Date.now() + 60_000 });
    return c.json({ ticket: t, path: `/api/v1/vms/${name}/vnc?ticket=${t}`, expiresInSec: 60 });
  });
  v1.post('/vms/:name/:action', async (c) => {
    const action = c.req.param('action').replace(/-/g, '_');
    if (!ops[action] || !('name' in ops[action].schema.shape)) return c.json({ error: `unknown action "${action}"` }, 404);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await call(action, { ...body, name: c.req.param('name') }));
  });
  v1.get('/isos', async (c) => c.json(await call('iso_list', {})));
  v1.get('/isos/catalog', async (c) => c.json(await call('iso_catalog', {})));
  v1.post('/isos', async (c) => {
    // Downloads can take minutes: start it and answer at once. GET /isos shows progress.
    const b = await c.req.json();
    const p = call('iso_add', b) as Promise<unknown>;
    const first = await Promise.race([p.then((r) => ({ done: r })), new Promise((r) => setTimeout(() => r(null), 1500))]).catch((e) => { throw e; });
    p.catch(() => {});
    return c.json(first ? (first as any).done : { status: 'downloading', src: b.src }, first ? 201 : 202);
  });
  v1.delete('/isos/:name', async (c) => c.json(await call('iso_remove', { name: c.req.param('name') })));
  app.route('/api/v1', v1);
  app.get('/vendor/:pkg/*', (c) => {
    const root = vendors[c.req.param('pkg')];
    const rel = c.req.path.split('/').slice(3).join('/');
    return (root && sendFile(root, rel)) || c.notFound();
  });
  app.get('*', (c) => {
    const rel = c.req.path === '/' ? 'index.html' : c.req.path.slice(1);
    return sendFile(webRoot, rel) || sendFile(webRoot, 'index.html') || c.notFound();
  });

  const listener = getRequestListener(app.fetch);
  const mcpClient = await localClient();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    if (u.pathname === '/mcp') {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'authorization, content-type, mcp-session-id, mcp-protocol-version');
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
      const h = req.headers.authorization || '';
      const given = h.startsWith('Bearer ') ? h.slice(7) : u.searchParams.get('key') || '';
      if (!given || !same(given, key)) { res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' }).end(JSON.stringify({ error: 'unauthorized' })); return; }
      if (req.method !== 'POST') { res.writeHead(405, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null })); return; }
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        const mcp = buildMcp(mcpClient);
        res.on('close', () => { transport.close(); mcp.close(); });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
      } catch (e: any) {
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: e.message }, id: null }));
      }
      return;
    }
    listener(req, res);
  });

  // noVNC speaks RFB over a websocket; QEMU speaks it on a unix socket. Bridge the two.
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url || '/', 'http://x');
    const m = u.pathname.match(/^\/api\/v1\/vms\/([^/]+)\/vnc$/);
    const t = tickets.get(u.searchParams.get('ticket') || '');
    const byKey = same(u.searchParams.get('key') || '', key);
    if (!m || (!byKey && (!t || t.exp < Date.now() || t.name !== m[1]))) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    if (t) tickets.delete(u.searchParams.get('ticket')!);
    let sock: string;
    try { sock = core.vncSocket(m[1]); } catch { socket.write('HTTP/1.1 409 Conflict\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const vnc = net.createConnection(sock);
      vnc.on('data', (d) => ws.readyState === ws.OPEN && ws.send(d));
      vnc.on('close', () => ws.close());
      vnc.on('error', () => ws.close());
      ws.on('message', (d) => vnc.write(d as Buffer));
      ws.on('close', () => vnc.destroy());
      ws.on('error', () => vnc.destroy());
    });
  });

  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, hostName, resolve); });
  const actual = (server.address() as net.AddressInfo).port;
  const url = `http://${hostName === '0.0.0.0' || hostName === '::' ? 'localhost' : hostName}:${actual}`;
  return { server, url, key, close: () => new Promise((r) => { clearInterval(timer); wss.close(); server.close(() => r()); server.closeAllConnections?.(); }) };
}
