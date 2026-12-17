// ISO store: ~/.local/share/hqvm/isos. Add from a path or URL, list, remove.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isosDir, ensureDirs } from './paths.ts';

export interface IsoInfo { name: string; path: string; bytes: number; status: 'ready' | 'downloading'; progress?: number; total?: number; modified?: string }
export interface IsoProgress { name: string; got: number; total: number }
export interface CatalogEntry { id: string; title: string; url: string; note?: string }

/** A short list of installer ISOs with stable URLs. Any other ISO works by URL or path. */
export const CATALOG: CatalogEntry[] = [
  { id: 'w3bs-os', title: 'W3BS OS 1.2.10 installer (w3bs.org/os)', url: 'https://github.com/profullstack/w3bs.org/releases/download/os-v1.2.10/w3bs-os-1.2.10-amd64.iso' },
  { id: 'alpine', title: 'Alpine Linux 3.21 (virt, 64 MB)', url: 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-virt-3.21.0-x86_64.iso' },
  { id: 'alpine-standard', title: 'Alpine Linux 3.21 (standard)', url: 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-standard-3.21.0-x86_64.iso' },
  { id: 'ubuntu-server', title: 'Ubuntu Server 24.04 LTS', url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.3-live-server-amd64.iso' },
  { id: 'netboot-xyz', title: 'netboot.xyz (boot any distro from the network, 2 MB)', url: 'https://boot.netboot.xyz/ipxe/netboot.xyz.iso' },
  { id: 'tinycore', title: 'Tiny Core Linux (desktop in 25 MB)', url: 'http://tinycorelinux.net/15.x/x86/release/TinyCore-current.iso' },
];

const active = new Map<string, { progress: number; got: number; total: number; error?: string }>();

const watchers = new Set<(p: IsoProgress) => void>();
/** Hear about every download in this process (bytes so far, total or 0 if unknown). Returns the unsubscribe. */
export function onIsoProgress(fn: (p: IsoProgress) => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
const tell = (p: IsoProgress) => { for (const w of watchers) { try { w(p); } catch { /* a broken listener must not fail the download */ } } };

function safeName(n: string): string {
  const base = path.basename(n).replace(/[^A-Za-z0-9._+-]/g, '_');
  if (!base || base.startsWith('.')) throw new Error(`bad ISO name: ${n}`);
  return base.toLowerCase().endsWith('.iso') || base.toLowerCase().endsWith('.img') ? base : base + '.iso';
}

export function isoList(): IsoInfo[] {
  ensureDirs();
  const out: IsoInfo[] = [];
  for (const f of fs.readdirSync(isosDir())) {
    if (f.endsWith('.partial')) continue;
    const p = path.join(isosDir(), f);
    const st = fs.statSync(p);
    if (st.isFile()) out.push({ name: f, path: p, bytes: st.size, status: 'ready', modified: st.mtime.toISOString() });
  }
  for (const [name, a] of active) out.push({ name, path: path.join(isosDir(), name), bytes: a.got, total: a.total, status: 'downloading', progress: a.progress });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Resolve what the user typed (store name, catalog id, path or URL) to a file path, downloading if needed. */
export async function resolveIso(src: string, onProgress?: (pct: number) => void): Promise<string> {
  ensureDirs();
  if (/^https?:\/\//i.test(src)) return (await isoAdd(src, {}, onProgress)).path;
  const cat = CATALOG.find((c) => c.id === src);
  if (cat) return (await isoAdd(cat.url, {}, onProgress)).path;
  if (path.isAbsolute(src) || src.startsWith('.') || src.startsWith('~')) {
    const p = path.resolve(src.replace(/^~(?=\/)/, process.env.HOME || '~'));
    if (!fs.existsSync(p)) throw new Error(`ISO not found: ${p}`);
    return p;
  }
  const inStore = path.join(isosDir(), path.basename(src));
  if (fs.existsSync(inStore)) return inStore;
  if (fs.existsSync(inStore + '.iso')) return inStore + '.iso';
  throw new Error(`ISO not found: ${src} (give a path, a URL, a name from "hqvm iso ls" or an id from "hqvm iso catalog")`);
}

/** Add an ISO to the store from a URL (downloaded), a catalog id, or a local path (copied). */
export async function isoAdd(src: string, opts: { name?: string } = {}, onProgress?: (pct: number) => void): Promise<IsoInfo> {
  ensureDirs();
  const cat = CATALOG.find((c) => c.id === src);
  if (cat) src = cat.url;
  const isUrl = /^https?:\/\//i.test(src);
  const name = safeName(opts.name || (isUrl ? new URL(src).pathname : src));
  const dest = path.join(isosDir(), name);
  if (fs.existsSync(dest)) return { name, path: dest, bytes: fs.statSync(dest).size, status: 'ready' };
  if (active.has(name)) throw new Error(`${name} is already downloading`);
  const tmp = dest + '.partial';
  active.set(name, { progress: 0, got: 0, total: 0 });
  try {
    if (isUrl) {
      const res = await fetch(src, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status} for ${src}`);
      const total = Number(res.headers.get('content-length') || 0);
      let got = 0, last = -1, told = 0;
      const state = active.get(name)!;
      state.total = total;
      tell({ name, got, total });
      const body = Readable.fromWeb(res.body as any);
      body.on('data', (c: Buffer) => {
        got += c.length;
        state.got = got;
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== last) { last = pct; state.progress = pct; onProgress?.(pct); }
        const t = Date.now();
        if (t - told >= 100) { told = t; tell({ name, got, total }); }
      });
      await pipeline(body, fs.createWriteStream(tmp));
      tell({ name, got, total: total || got });
    } else {
      const p = path.resolve(src);
      if (!fs.existsSync(p)) throw new Error(`ISO not found: ${p}`);
      await fs.promises.copyFile(p, tmp);
    }
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  } finally {
    active.delete(name);
  }
  return { name, path: dest, bytes: fs.statSync(dest).size, status: 'ready' };
}

export function isoRemove(name: string): { removed: string } {
  const p = path.join(isosDir(), path.basename(name));
  if (!fs.existsSync(p)) throw new Error(`ISO not found: ${name}`);
  fs.rmSync(p);
  return { removed: path.basename(name) };
}
