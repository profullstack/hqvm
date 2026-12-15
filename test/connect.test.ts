import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hqvm-conn-'));
process.env.HQVM_HOME = path.join(tmp, 'data');
process.env.HQVM_CONFIG = path.join(tmp, 'config');
process.env.XDG_CONFIG_HOME = path.join(tmp, 'xdg');
const connect = await import('../src/connect.ts');
const { serve } = await import('../src/server.ts');

test('pkce challenge is the S256 of the verifier', () => {
  const p = connect.pkce();
  assert.equal(p.challenge, crypto.createHash('sha256').update(p.verifier).digest('base64url'));
  assert.ok(p.verifier.length >= 43);
});
test('authorize URL carries PKCE, state and the loopback redirect; no secret', () => {
  const u = new URL(connect.authorizeUrl('http://127.0.0.1:5555/callback', 'st', 'ch'));
  assert.equal(u.origin + u.pathname, 'https://coinpayportal.com/api/oauth/authorize');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:5555/callback');
  assert.equal(u.searchParams.get('state'), 'st');
  assert.equal(u.searchParams.get('client_secret'), null);
});
test('nothing connected by default; w3bs account is read from the w3bs CLI login', () => {
  assert.deepEqual(connect.connections(), { coinpay: null, w3bs: null });
  fs.mkdirSync(path.join(tmp, 'xdg', 'w3bs'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'xdg', 'w3bs', 'auth.json'), JSON.stringify({ 'https://w3bs.org': { access_token: 'secret', username: 'someone' } }));
  assert.deepEqual(connect.connections().w3bs, { username: 'someone' });
  assert.ok(!JSON.stringify(connect.connections()).includes('secret'));
});
test('server: CoinPay sign-in only starts on loopback, and a bad callback never hands out the key', async () => {
  const s = await serve({ port: 0, key: 'hqvm_testkey' });
  try {
    const st = await (await fetch(s.url + '/api/auth/status')).json() as any;
    assert.equal(st.coinpay.available, true); assert.equal(st.coinpay.owner, null);
    const start = await fetch(s.url + '/api/auth/coinpay/start', { redirect: 'manual' });
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get('location')!);
    assert.equal(loc.searchParams.get('redirect_uri'), s.url + '/callback');
    // fetch() will not send a custom Host header, so use a raw request.
    const http = await import('node:http');
    const remoteStatus = await new Promise<number>((resolve, reject) => http.get(s.url + '/api/auth/coinpay/start', { headers: { host: '192.168.1.5:7780' } }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject));
    assert.equal(remoteStatus, 400);
    for (const q of ['?code=x&state=forged', '?state=' + loc.searchParams.get('state'), '?error=access_denied&state=' + loc.searchParams.get('state')]) {
      const cb = await fetch(s.url + '/callback' + q, { redirect: 'manual' });
      assert.equal(cb.status, 302);
      assert.ok(cb.headers.get('location')!.startsWith('/#signin_error='), q);
      assert.ok(!cb.headers.get('location')!.includes('hqvm_testkey'));
    }
    assert.equal((await fetch(s.url + '/api/v1/vms')).status, 401);
  } finally { await s.close(); }
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
