import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assetFor, pickRelease, unsupported, newestAppImage, findDesktop, releases, download, install, launch } from '../src/desktop.ts';

const asset = (name: string, size = 4) => ({ name, url: `https://example.test/${name}`, size });
const all = ['hqvm-0.1.3-linux-amd64.deb', 'hqvm-0.1.3-linux-x86_64.AppImage', 'hqvm-0.1.3-mac-arm64.dmg', 'hqvm-0.1.3-mac-x64.dmg', 'hqvm-0.1.3.apk'].map((n) => asset(n));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hqvm-desk-'));

test('each machine gets its own release file', () => {
  assert.equal(assetFor('linux', 'x64', all)?.name, 'hqvm-0.1.3-linux-x86_64.AppImage');
  assert.equal(assetFor('darwin', 'arm64', all)?.name, 'hqvm-0.1.3-mac-arm64.dmg');
  assert.equal(assetFor('darwin', 'x64', all)?.name, 'hqvm-0.1.3-mac-x64.dmg');
  assert.equal(assetFor('linux', 'arm64', all), null);
  assert.equal(assetFor('win32', 'x64', all), null);
});
test('a tag whose build has not finished is skipped for the one before it', () => {
  const pick = pickRelease([{ tag: 'v0.1.4', assets: [] }, { tag: 'v0.1.3', assets: all }], 'linux', 'x64');
  assert.equal(pick?.tag, 'v0.1.3');
  assert.equal(pickRelease([{ tag: 'v0.1.4', assets: [] }], 'linux', 'x64'), null);
});
test('a session without a display is told so, with what to use instead', () => {
  assert.match(unsupported('linux', 'x64', {}) || '', /no display.*hqvm tui/s);
  assert.equal(unsupported('linux', 'x64', { DISPLAY: ':0' }), null);
  assert.equal(unsupported('linux', 'x64', { WAYLAND_DISPLAY: 'wayland-0' }), null);
  assert.equal(unsupported('darwin', 'arm64', {}), null);
  assert.match(unsupported('win32', 'x64', {}) || '', /Linux and macOS/);
  assert.match(unsupported('linux', 'arm64', { DISPLAY: ':0' }) || '', /arm64/);
});
test('the newest downloaded build wins, by version number', () => {
  const dir = tmp();
  for (const v of ['0.1.9', '0.1.10', '0.1.2']) fs.writeFileSync(path.join(dir, `hqvm-${v}-linux-x86_64.AppImage`), '');
  fs.writeFileSync(path.join(dir, 'hqvm-0.2.0-linux-x86_64.AppImage.partial'), '');
  assert.equal(newestAppImage(dir)?.version, '0.1.10');
  assert.equal(newestAppImage(path.join(dir, 'missing')), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('an installed app is found on PATH before a download, and the bundled CLI opens its own app', () => {
  const dir = tmp(), bin = path.join(dir, 'bin'), dl = path.join(dir, 'dl');
  fs.mkdirSync(bin); fs.mkdirSync(dl);
  fs.writeFileSync(path.join(dl, 'hqvm-0.1.3-linux-x86_64.AppImage'), '');
  assert.equal(findDesktop({ platform: 'linux', env: { PATH: bin }, dir: dl, electron: false })?.kind, 'appimage');
  fs.writeFileSync(path.join(bin, 'hqvm-desktop'), '');
  assert.deepEqual(findDesktop({ platform: 'linux', env: { PATH: bin }, dir: dl, electron: false }), { path: path.join(bin, 'hqvm-desktop'), kind: 'installed' });
  assert.deepEqual(findDesktop({ platform: 'linux', env: { APPIMAGE: path.join(dl, 'hqvm-0.1.3-linux-x86_64.AppImage') }, electron: true, execPath: '/tmp/.mount_x/hqvm-desktop' }), { path: path.join(dl, 'hqvm-0.1.3-linux-x86_64.AppImage'), kind: 'self' });
  assert.equal(findDesktop({ platform: 'linux', env: {}, electron: true, execPath: '/opt/hqvm/hqvm-desktop' })?.path, '/opt/hqvm/hqvm-desktop');
  fs.rmSync(dir, { recursive: true, force: true });
});
test('drafts and pre-releases are not offered, and a GitHub error names the releases page', async () => {
  const body = JSON.stringify([{ tag_name: 'v0.2.0', draft: true, assets: [] }, { tag_name: 'v0.1.3', assets: [{ name: 'a.dmg', browser_download_url: 'https://example.test/a.dmg', size: 7 }] }]);
  assert.deepEqual(await releases((async () => new Response(body)) as any), [{ tag: 'v0.1.3', assets: [{ name: 'a.dmg', url: 'https://example.test/a.dmg', size: 7 }] }]);
  await assert.rejects(releases((async () => new Response('rate limited', { status: 403 })) as any), /HTTP 403.*releases/s);
});
test('a download lands whole or not at all', async () => {
  const dir = tmp(), dest = path.join(dir, 'sub', 'app.AppImage');
  const seen: number[] = [];
  await download(asset('app.AppImage', 4), dest, (p) => seen.push(p.got), (async () => new Response('abcd')) as any);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'abcd');
  assert.equal(seen.at(-1), 4);
  const short = path.join(dir, 'short.AppImage');
  await assert.rejects(download(asset('short.AppImage', 9), short, undefined, (async () => new Response('abcd')) as any), /4 bytes, expected 9/);
  assert.ok(!fs.existsSync(short) && !fs.existsSync(short + '.partial'));
  await assert.rejects(download(asset('gone.AppImage'), path.join(dir, 'gone'), undefined, (async () => new Response('', { status: 404 })) as any), /HTTP 404/);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('install downloads once, makes it executable and drops the older build', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'hqvm-0.1.2-linux-x86_64.AppImage'), 'old');
  let downloads = 0;
  const fetcher = (async (url: string) => {
    if (String(url).includes('api.github.com')) return new Response(JSON.stringify([{ tag_name: 'v0.1.3', assets: [{ name: 'hqvm-0.1.3-linux-x86_64.AppImage', browser_download_url: 'https://example.test/x', size: 4 }] }]));
    downloads++; return new Response('abcd');
  }) as any;
  const a = await install({ platform: 'linux', arch: 'x64', dir, fetcher });
  assert.deepEqual([a.version, a.fresh, a.kind], ['0.1.3', true, 'appimage']);
  assert.ok(fs.statSync(a.path).mode & 0o100);
  assert.deepEqual(fs.readdirSync(dir), ['hqvm-0.1.3-linux-x86_64.AppImage']);
  const b = await install({ platform: 'linux', arch: 'x64', dir, fetcher });
  assert.equal(b.fresh, false);
  assert.equal(downloads, 1);
  await assert.rejects(install({ platform: 'linux', arch: 'arm64', dir, fetcher }), /no desktop build for linux arm64/);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('launch lets go of an app that stays up and reports one that dies at once', async () => {
  const dir = tmp(), log = path.join(dir, 'log');
  const script = (name: string, body: string) => { const p = path.join(dir, name); fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return p; };
  const up = await launch({ path: script('up', 'echo "$1"; exec sleep 5'), kind: 'installed' }, ['hqvm://new'], { platform: 'linux', logFile: log, settleMs: 300 });
  assert.ok(up.pid);
  assert.equal(fs.readFileSync(log, 'utf8').trim(), 'hqvm://new');
  process.kill(-up.pid!);
  await assert.rejects(launch({ path: script('down', 'echo no fuse >&2; exit 3'), kind: 'installed' }, [], { platform: 'linux', logFile: log, settleMs: 2000 }), /exit 3/);
  assert.match(fs.readFileSync(log, 'utf8'), /no fuse/);
  // An AppImage that cannot mount itself gets a second go, unpacked.
  const fuse = await launch({ path: script('fuse', '[ -n "$APPIMAGE_EXTRACT_AND_RUN" ] || { echo "AppImages require FUSE to run." >&2; exit 127; }\nexec sleep 5'), kind: 'appimage' }, [], { platform: 'linux', logFile: log, settleMs: 300 });
  process.kill(-fuse.pid!);
  // Any other early exit is reported as it is, not retried.
  await assert.rejects(launch({ path: script('nodisp', 'echo "cannot open display" >&2; exit 1'), kind: 'appimage' }, [], { platform: 'linux', logFile: log, settleMs: 2000 }), /exit 1/);
  assert.match(fs.readFileSync(log, 'utf8'), /cannot open display/);
  // The bundled CLI runs with ELECTRON_RUN_AS_NODE; the app must not inherit it.
  process.env.ELECTRON_RUN_AS_NODE = '1';
  try {
    const clean = await launch({ path: script('env', 'echo "node=[$ELECTRON_RUN_AS_NODE]"; exec sleep 5'), kind: 'self' }, [], { platform: 'linux', logFile: log, settleMs: 300 });
    assert.equal(fs.readFileSync(log, 'utf8').trim(), 'node=[]');
    process.kill(-clean.pid!);
  } finally { delete process.env.ELECTRON_RUN_AS_NODE; }
  await assert.rejects(launch({ path: path.join(dir, 'nope'), kind: 'installed' }, [], { platform: 'linux', logFile: log, settleMs: 300 }), /was not found/);
  fs.rmSync(dir, { recursive: true, force: true });
});
