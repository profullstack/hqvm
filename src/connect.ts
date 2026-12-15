// Account connections: CoinPay (OAuth 2.1, authorization code + PKCE, loopback redirect) and
// W3BS (the `w3bs` CLI's own OAuth login, which the fleet features use).
// A CoinPay account is bound by its `sub`. Its email is never used to identify anyone.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { configDir, ensureDirs } from './paths.ts';

export const COINPAY = {
  issuer: process.env.HQVM_COINPAY_ISSUER || 'https://coinpayportal.com',
  // A public client (no secret), registered for loopback redirects on any port (RFC 8252).
  clientId: process.env.HQVM_COINPAY_CLIENT_ID || 'cp_d2f4ab7bf5a3d209c0765cc4',
  scope: 'openid profile email',
};
export interface CoinpayConnection { sub: string; name: string | null; connectedAt: string; accessToken: string; refreshToken: string | null; expiresAt: number | null }
export interface Connections { coinpay: { sub: string; name: string | null; connectedAt: string } | null; w3bs: { username: string } | null }

const file = () => path.join(configDir(), 'connections.json');
function read(): { coinpay?: CoinpayConnection } { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } }
function write(v: { coinpay?: CoinpayConnection }) { ensureDirs(); fs.writeFileSync(file(), JSON.stringify(v, null, 2) + '\n', { mode: 0o600 }); fs.chmodSync(file(), 0o600); }

const b64url = (b: Buffer) => b.toString('base64url');
export function pkce() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
}
export function authorizeUrl(redirectUri: string, state: string, challenge: string): string {
  const q = new URLSearchParams({ response_type: 'code', client_id: COINPAY.clientId, redirect_uri: redirectUri, scope: COINPAY.scope, state, code_challenge: challenge, code_challenge_method: 'S256' });
  return `${COINPAY.issuer}/api/oauth/authorize?${q}`;
}

async function form(url: string, body: Record<string, string>): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(body) });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`CoinPay ${j.error || res.status}: ${j.error_description || 'request failed'}`);
  return j;
}
/** Swap an authorization code for tokens, read the account's sub, and save the connection. */
export async function finishCoinpay(code: string, verifier: string, redirectUri: string, opts: { requireSub?: string } = {}): Promise<CoinpayConnection> {
  const t = await form(`${COINPAY.issuer}/api/oauth/token`, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: COINPAY.clientId, code_verifier: verifier });
  const res = await fetch(`${COINPAY.issuer}/api/oauth/userinfo`, { headers: { authorization: `Bearer ${t.access_token}` } });
  const u: any = await res.json().catch(() => ({}));
  if (!res.ok || !u.sub) throw new Error('CoinPay did not return an account id (sub)');
  if (opts.requireSub && u.sub !== opts.requireSub) throw new Error('that CoinPay account is not the one connected to this hqvm');
  const conn: CoinpayConnection = { sub: String(u.sub), name: u.name || u.preferred_username || u.username || null, connectedAt: new Date().toISOString(), accessToken: t.access_token, refreshToken: t.refresh_token || null, expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null };
  const prev = read().coinpay;
  if (prev && prev.sub === conn.sub) conn.connectedAt = prev.connectedAt;
  write({ ...read(), coinpay: conn });
  return conn;
}

function openBrowser(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try { spawn(cmd, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* headless */ }
}

/** `hqvm connect coinpay`: browser + loopback; over SSH, paste the address the browser ends on. */
export async function connectCoinpay(say: (s: string) => void = console.error): Promise<CoinpayConnection> {
  const { verifier, challenge } = pkce();
  const state = b64url(crypto.randomBytes(16));
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const redirectUri = `http://127.0.0.1:${(server.address() as any).port}/callback`;
  const url = authorizeUrl(redirectUri, state, challenge);
  const fromUrl = (raw: string): string => {
    const u = new URL(raw, redirectUri);
    if (u.searchParams.get('error')) throw new Error(`CoinPay: ${u.searchParams.get('error_description') || u.searchParams.get('error')}`);
    if (u.searchParams.get('state') !== state) throw new Error('state mismatch: start again with hqvm connect coinpay');
    const code = u.searchParams.get('code');
    if (!code) throw new Error('no code in that address');
    return code;
  };
  say(`Open this to connect your CoinPay account:\n\n  ${url}\n`);
  if (process.env.SSH_CONNECTION || (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === 'linux')) {
    say('On another computer? Sign in there; the browser will end on an address starting with http://127.0.0.1 that does not load. Paste that whole address here and press Enter.');
  } else openBrowser(url);
  const rl = process.stdin.isTTY ? readline.createInterface({ input: process.stdin, output: process.stderr }) : null;
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for CoinPay sign-in (10 minutes)')), 600_000);
      timer.unref();
      server.on('request', (req, res) => {
        if (!req.url?.startsWith('/callback')) { res.writeHead(404).end(); return; }
        try {
          const c = fromUrl(req.url);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><meta charset="utf-8"><title>hqvm</title><body style="font:16px system-ui;padding:3rem;background:#111;color:#eee"><h1>CoinPay connected</h1><p>You can close this tab and go back to hqvm.</p>');
          resolve(c);
        } catch (e: any) {
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(e.message);
          reject(e);
        }
      });
      rl?.on('line', (line) => { if (line.trim()) { try { resolve(fromUrl(line.trim())); } catch (e) { reject(e as Error); } } });
    });
    return await finishCoinpay(code, verifier, redirectUri);
  } finally { rl?.close(); server.close(); server.closeAllConnections?.(); }
}

const w3bsAuthFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'w3bs', 'auth.json');
export function w3bsAccount(): { username: string } | null {
  try {
    const a = JSON.parse(fs.readFileSync(w3bsAuthFile(), 'utf8'));
    const entry: any = a['https://w3bs.org'] || Object.values(a)[0];
    return entry?.username ? { username: String(entry.username) } : null;
  } catch { return null; }
}
/** `hqvm connect w3bs`: sign the w3bs CLI in (its own OAuth 2.1 flow), which is what fleet commands use. */
export async function connectW3bs(): Promise<{ username: string }> {
  const have = w3bsAccount();
  if (have) return have;
  const w3bs = process.env.HQVM_W3BS || 'w3bs';
  await new Promise<void>((resolve, reject) => {
    spawn(w3bs, ['login'], { stdio: 'inherit' })
      .on('error', (e: any) => reject(new Error(e.code === 'ENOENT' ? 'the w3bs CLI is not installed: curl -fsSL https://w3bs.org/install.sh | sh' : e.message)))
      .on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`w3bs login exited with ${c}`))));
  });
  const now = w3bsAccount();
  if (!now) throw new Error('w3bs login finished but no account was saved');
  return now;
}

/** What is connected. Never returns tokens. */
export function connections(): Connections {
  const c = read().coinpay;
  return { coinpay: c ? { sub: c.sub, name: c.name, connectedAt: c.connectedAt } : null, w3bs: w3bsAccount() };
}
export async function disconnect(a: { provider: 'coinpay' | 'w3bs' }): Promise<Connections> {
  if (a.provider === 'coinpay') {
    const c = read().coinpay;
    if (c) {
      const token = c.refreshToken || c.accessToken;
      await form(`${COINPAY.issuer}/api/oauth/revoke`, { token, client_id: COINPAY.clientId }).catch(() => {});
      const rest = read(); delete rest.coinpay; write(rest);
    }
  } else {
    await new Promise<void>((resolve) => execFile(process.env.HQVM_W3BS || 'w3bs', ['logout'], () => resolve()));
  }
  return connections();
}
export const coinpayOwnerSub = () => read().coinpay?.sub ?? null;
