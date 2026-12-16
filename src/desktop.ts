// `hqvm desktop`: open the desktop app, fetching it from the GitHub release when it is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { home } from './paths.ts';
import { newer } from './update.ts';
import type { Progress } from './progress.ts';

export const RELEASES = 'https://github.com/profullstack/hqvm/releases';
const API = 'https://api.github.com/repos/profullstack/hqvm/releases?per_page=15';

export interface Asset { name: string; url: string; size: number }
export interface Release { tag: string; assets: Asset[] }
export interface Found { path: string; kind: 'self' | 'installed' | 'appimage' | 'app'; version?: string }

/** Where downloaded builds are kept. */
export const desktopDir = () => path.join(home(), 'desktop');

/** The release file this machine can run, or null when no build exists for it. */
export function assetFor(platform: string, arch: string, assets: Asset[]): Asset | null {
  const want = platform === 'linux' ? (arch === 'x64' ? /-linux-x86_64\.AppImage$/ : null)
    : platform === 'darwin' ? (arch === 'arm64' ? /-mac-arm64\.dmg$/ : arch === 'x64' ? /-mac-x64\.dmg$/ : null)
    : null;
  return want ? assets.find((a) => want.test(a.name)) ?? null : null;
}

/** Newest release that has a build for this machine. A fresh tag has none until its CI build ends. */
export function pickRelease(releases: Release[], platform: string, arch: string): { tag: string; asset: Asset } | null {
  for (const r of releases) { const asset = assetFor(platform, arch, r.assets); if (asset) return { tag: r.tag, asset }; }
  return null;
}

/** Why the app cannot run here, or null when it can. */
export function unsupported(platform: string, arch: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (platform !== 'linux' && platform !== 'darwin') return 'The desktop app is built for Linux and macOS only. Use the web app instead: hqvm serve';
  if (platform === 'linux' && arch !== 'x64') return `There is no Linux ${arch} build of the desktop app yet. Use the web app instead: hqvm serve`;
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return 'This session has no display (no DISPLAY or WAYLAND_DISPLAY), so a desktop app cannot open here. Use hqvm tui in this terminal, or hqvm serve and open the web app from another machine.';
  return null;
}

const versionOf = (file: string) => /hqvm-(\d+\.\d+\.\d+)-/.exec(path.basename(file))?.[1];

/** Newest AppImage in a directory of downloads. */
export function newestAppImage(dir: string): Found | null {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const found = names.filter((n) => /\.AppImage$/.test(n) && versionOf(n)).sort((a, b) => newer(versionOf(a)!, versionOf(b)!) ? -1 : 1)[0];
  return found ? { path: path.join(dir, found), kind: 'appimage', version: versionOf(found) } : null;
}

/** The desktop app already on this machine, if any. */
export function findDesktop(o: { platform?: string; env?: NodeJS.ProcessEnv; dir?: string; electron?: boolean; execPath?: string } = {}): Found | null {
  const platform = o.platform ?? process.platform, env = o.env ?? process.env;
  const exists = (p: string) => { try { return fs.statSync(p).isFile() || fs.statSync(p).isDirectory(); } catch { return false; } };
  // This CLI is the copy bundled in the app: open the app it came with.
  if (o.electron ?? !!process.versions.electron) {
    if (env.APPIMAGE && exists(env.APPIMAGE)) return { path: env.APPIMAGE, kind: 'self' };
    return { path: o.execPath ?? process.execPath, kind: 'self' };
  }
  if (platform === 'darwin') {
    for (const p of ['/Applications/hqvm.app', path.join(os.homedir(), 'Applications', 'hqvm.app')]) if (exists(p)) return { path: p, kind: 'app' };
    return null;
  }
  for (const d of (env.PATH || '').split(path.delimiter).filter(Boolean)) { const p = path.join(d, 'hqvm-desktop'); if (exists(p)) return { path: p, kind: 'installed' }; }
  if (exists('/opt/hqvm/hqvm-desktop')) return { path: '/opt/hqvm/hqvm-desktop', kind: 'installed' };
  return newestAppImage(o.dir ?? desktopDir());
}

export async function releases(fetcher: typeof fetch = fetch): Promise<Release[]> {
  const res = await fetcher(API, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'hqvm' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`could not list the releases (GitHub answered HTTP ${res.status}). Download the app yourself: ${RELEASES}`);
  const list = (await res.json()) as any[];
  return list.filter((r) => !r.draft && !r.prerelease).map((r) => ({ tag: String(r.tag_name), assets: (r.assets || []).map((a: any) => ({ name: String(a.name), url: String(a.browser_download_url), size: Number(a.size) || 0 })) }));
}

/** Stream a release file to `dest` through a .partial file, so a broken download is never run. */
export async function download(asset: Asset, dest: string, onProgress: (p: Progress) => void = () => {}, fetcher: typeof fetch = fetch): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetcher(asset.url, { headers: { 'user-agent': 'hqvm' }, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`could not download ${asset.name} (HTTP ${res.status}). Get it from ${RELEASES}`);
  const total = Number(res.headers.get('content-length')) || asset.size;
  const part = dest + '.partial';
  const file = fs.createWriteStream(part);
  let got = 0;
  try {
    for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
      got += chunk.length;
      if (!file.write(chunk)) await new Promise<void>((r) => file.once('drain', () => r()));
      onProgress({ name: asset.name, got, total });
    }
    await new Promise<void>((resolve, reject) => file.end((e: any) => e ? reject(e) : resolve()));
    if (asset.size && got !== asset.size) throw new Error(`${asset.name} came down as ${got} bytes, expected ${asset.size}. Try again.`);
    fs.renameSync(part, dest);
  } catch (e) { file.destroy(); fs.rmSync(part, { force: true }); throw e; }
}

/** Download the newest build for this machine. Returns the file and whether it was already there. */
export async function install(o: { platform?: string; arch?: string; dir?: string; onProgress?: (p: Progress) => void; fetcher?: typeof fetch } = {}): Promise<Found & { fresh: boolean }> {
  const platform = o.platform ?? process.platform, arch = o.arch ?? process.arch;
  const pick = pickRelease(await releases(o.fetcher), platform, arch);
  if (!pick) throw new Error(`no desktop build for ${platform} ${arch} on the releases page: ${RELEASES}`);
  const version = pick.tag.replace(/^v/, '');
  const dir = o.dir ?? (platform === 'darwin' ? path.join(os.homedir(), 'Downloads') : desktopDir());
  const dest = path.join(dir, pick.asset.name);
  const kind = platform === 'darwin' ? 'app' : 'appimage';
  if (fs.existsSync(dest) && (!pick.asset.size || fs.statSync(dest).size === pick.asset.size)) return { path: dest, kind, version, fresh: false };
  await download(pick.asset, dest, o.onProgress, o.fetcher);
  if (platform !== 'darwin') {
    fs.chmodSync(dest, 0o755);
    // Keep one build: older downloads are dead weight at ~100 MB each.
    for (const n of fs.readdirSync(dir)) if (/\.AppImage$/.test(n) && n !== pick.asset.name) fs.rmSync(path.join(dir, n), { force: true });
  }
  return { path: dest, kind, version, fresh: true };
}

/** Start the app detached from this terminal. Resolves once it has stayed up for a moment. */
export async function launch(found: Found, args: string[] = [], o: { platform?: string; logFile?: string; settleMs?: number } = {}): Promise<{ pid?: number; log?: string }> {
  const platform = o.platform ?? process.platform;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // set by the bundled CLI's shim; with it the app would start as plain Node
  if (platform === 'darwin') {
    // A .dmg opens in Finder for the drag to Applications; an .app starts.
    const a = found.path.endsWith('.app') ? ['-a', found.path, ...(args.length ? ['--args', ...args] : [])] : [found.path];
    await run('open', a, env, 0);
    return {};
  }
  const log = o.logFile ?? path.join(desktopDir(), 'desktop.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const settle = o.settleMs ?? 2500;
  let r = await run(found.path, args, env, settle, log);
  // An AppImage needs FUSE 2 to mount itself; without it, it can unpack and run instead.
  const noFuse = () => { try { return /fuse/i.test(fs.readFileSync(log, 'utf8').slice(0, 4000)); } catch { return false; } };
  if (r.code !== null && r.code !== 0 && found.kind === 'appimage' && noFuse()) r = await run(found.path, args, { ...env, APPIMAGE_EXTRACT_AND_RUN: '1' }, settle, log);
  if (r.code !== null && r.code !== 0) throw new Error(`the desktop app exited right away (exit ${r.code}). Its output is in ${log}`);
  return { pid: r.pid, log };
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, settleMs: number, log?: string): Promise<{ code: number | null; pid?: number }> {
  return new Promise((resolve, reject) => {
    const fd = log ? fs.openSync(log, 'w') : null;
    const child = spawn(cmd, args, { detached: true, env, stdio: fd === null ? 'ignore' : ['ignore', fd, fd] });
    if (fd !== null) fs.closeSync(fd);
    let timer: NodeJS.Timeout | null = null;
    child.on('error', (e: any) => { if (timer) clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? `${cmd} was not found` : e.code === 'EACCES' ? `${cmd} is not executable` : e.message)); });
    child.on('exit', (code) => { if (timer) clearTimeout(timer); resolve({ code: code ?? 1, pid: child.pid }); });
    // Still running after the settle time: it is up. Let go of it so this command can end.
    if (settleMs > 0) timer = setTimeout(() => { child.removeAllListeners('exit'); child.unref(); resolve({ code: null, pid: child.pid }); }, settleMs);
  });
}
