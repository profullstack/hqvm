// Typed client for the hqvm HTTP API (src/server.ts in the repo root).
// No React or React Native imports here, so the same module runs under Node for the smoke test.

export interface Forward { host: number; guest: number; proto?: 'tcp' | 'udp' }
export type Boot = 'auto' | 'disk' | 'cdrom';
export type VmState = 'running' | 'paused' | 'stopped';
export interface VmInfo {
  name: string;
  cpus: number;
  memoryMb: number;
  diskGb: number;
  iso: string | null;
  boot: Boot;
  firmware: 'bios' | 'uefi';
  compat: boolean;
  forwards: Forward[];
  notes: string;
  createdAt: string;
  state: VmState;
  pid: number | null;
  accel: 'kvm' | 'tcg';
  diskBytes: number;
  startedAt: string | null;
}
export interface CreateOpts {
  name: string;
  cpus?: number;
  memoryMb?: number;
  diskGb?: number;
  /** A store name, a catalog id or an http(s) URL. */
  iso?: string;
  boot?: Boot;
  firmware?: 'bios' | 'uefi';
  compat?: boolean;
  forwards?: Forward[];
  notes?: string;
  start?: boolean;
}
export interface HostInfo {
  hostname: string;
  kvm: boolean;
  qemu: string | null;
  cpus: number;
  memoryMb: number;
  freeMemoryMb: number;
  load: number[];
  home: string;
  vms: number;
  running: number;
}
export interface StatPoint { ts: number; cpuPct: number; rssMb: number }
export interface Stats { host: HostInfo; history: Record<string, StatPoint[]> }
export interface Snapshot { name: string; date: string; vmStateBytes: number }
export interface IsoInfo { name: string; path: string; bytes: number; status: 'ready' | 'downloading'; progress?: number; modified?: string }
export interface CatalogEntry { id: string; title: string; url: string; note?: string }
export interface Health { ok: boolean; name: string; version: string }

/** What the app keeps per server. `key` is the God Mode key: it lives in the secure store only. */
export interface Server { id: string; name: string; url: string; key: string }

/** Every failure from this module is an ApiError with a message fit to show as is. status 0 = never reached the server. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** "192.168.1.5:7780/" -> "http://192.168.1.5:7780". Throws ApiError on something that is not a URL. */
export function normalizeUrl(input: string): string {
  let s = input.trim();
  if (!s) throw new ApiError('enter the server URL, e.g. http://192.168.1.5:7780', 0);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  const m = s.match(/^(https?):\/\/([^/?#\s]+)([^?#\s]*)/i);
  if (!m) throw new ApiError(`not an http(s) URL: ${input.trim()}`, 0);
  return `${m[1].toLowerCase()}://${m[2]}${m[3].replace(/\/+$/, '')}`;
}

/** Split a connection link ("http://host:7780/#key=hqvm_...") into url + key. null when there is no key in it. */
export function parseConnectionLink(link: string): { url: string; key: string } | null {
  const s = link.trim();
  const m = s.match(/[#?&]key=([^&#\s]+)/);
  if (!m) return null;
  try {
    return { url: normalizeUrl(s.split(/[#?]/)[0]), key: decodeURIComponent(m[1]) };
  } catch {
    return null;
  }
}

export const isPlainHttp = (url: string) => /^http:\/\//i.test(url);

/** True for hosts that only make sense on a LAN or the device itself. */
export function isLocalHost(url: string): boolean {
  const host = (url.match(/^https?:\/\/(\[[^\]]+\]|[^/:]+)/i)?.[1] || '').toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal') || !host.includes('.')) return true;
  if (host.startsWith('[')) return /^\[(::1|f[cd]|fe80)/.test(host);
  const p = host.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n))) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}

/** The web app's deep link for one VM's interactive noVNC console, full viewport. */
export const consoleUrl = (s: Pick<Server, 'url' | 'key'>, vm: string) => `${s.url}/#key=${encodeURIComponent(s.key)}&console=${encodeURIComponent(vm)}`;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)] + (b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]) + (c === undefined ? '=' : B64[c & 63]);
  }
  return out;
}

export interface RequestOpts { method?: string; body?: unknown; timeoutMs?: number }
const SLOW = 15 * 60_000; // create / iso_attach can download an ISO before they answer

export function createApi(server: Pick<Server, 'url' | 'key'>) {
  const base = server.url.replace(/\/+$/, '');

  async function raw(path: string, o: RequestOpts = {}, auth = true): Promise<Response> {
    const ctl = new AbortController();
    const ms = o.timeoutMs ?? 15_000;
    const t = setTimeout(() => ctl.abort(), ms);
    let res: Response;
    try {
      res = await fetch(base + path, {
        method: o.method || (o.body === undefined ? 'GET' : 'POST'),
        headers: { accept: 'application/json', ...(auth ? { authorization: `Bearer ${server.key}` } : {}), ...(o.body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal: ctl.signal,
      });
    } catch (e) {
      if (ctl.signal.aborted) throw new ApiError(`no answer from ${base} after ${Math.round(ms / 1000)} s`, 0);
      throw new ApiError(`cannot reach ${base} (${errorMessage(e)}). Check the URL, that the phone is on the same network, and that the server runs with "hqvm serve -H 0.0.0.0".`, 0);
    } finally {
      clearTimeout(t);
    }
    if (!res.ok) {
      let msg = '';
      try {
        const text = await res.text();
        try { msg = String((JSON.parse(text) as { error?: unknown }).error ?? ''); } catch { msg = text.slice(0, 200); }
      } catch { /* body unreadable: fall through to the status line */ }
      throw new ApiError(msg || `HTTP ${res.status} from ${base}${path}`, res.status);
    }
    return res;
  }

  async function json<T>(path: string, o: RequestOpts = {}, auth = true): Promise<T> {
    const res = await raw(path, o, auth);
    try {
      return (await res.json()) as T;
    } catch {
      throw new ApiError(`${base}${path} did not answer with JSON: is this an hqvm server?`, res.status);
    }
  }

  const vm = (name: string) => `/api/v1/vms/${encodeURIComponent(name)}`;
  const action = <T = VmInfo>(name: string, act: string, body: Record<string, unknown> = {}, timeoutMs = 120_000) => json<T>(`${vm(name)}/${act}`, { method: 'POST', body, timeoutMs });
  const rpc = async <T>(op: string, args: Record<string, unknown> = {}, timeoutMs?: number) => (await json<{ result: T }>('/api/v1/rpc', { body: { op, args }, timeoutMs })).result;
  /** GET a list; if the server answers with something that is not a list, ask the same thing over /rpc. */
  async function listOr<T>(path: string, op: string): Promise<T[]> {
    const direct = await json<unknown>(path);
    return Array.isArray(direct) ? (direct as T[]) : rpc<T[]>(op);
  }

  return {
    base,
    health: () => json<Health>('/api/health', {}, false),
    host: () => json<HostInfo>('/api/v1/host'),
    stats: () => json<Stats>('/api/v1/stats'),
    vms: () => json<VmInfo[]>('/api/v1/vms'),
    vm: (name: string) => json<VmInfo>(vm(name)),
    create: (o: CreateOpts) => json<VmInfo>('/api/v1/vms', { body: o, timeoutMs: SLOW }),
    update: (name: string, patch: Partial<Pick<VmInfo, 'cpus' | 'memoryMb' | 'boot' | 'firmware' | 'compat' | 'notes' | 'forwards'>>) => json<VmInfo>(vm(name), { method: 'PATCH', body: patch }),
    remove: (name: string, force = false) => json<{ removed: string }>(`${vm(name)}${force ? '?force=1' : ''}`, { method: 'DELETE', timeoutMs: 60_000 }),
    start: (name: string) => action(name, 'start'),
    stop: (name: string) => action(name, 'stop'),
    kill: (name: string) => action(name, 'kill'),
    pause: (name: string) => action(name, 'pause'),
    resume: (name: string) => action(name, 'resume'),
    reset: (name: string) => action(name, 'reset'),
    isoAttach: (name: string, iso: string) => action(name, 'iso_attach', { iso }, SLOW),
    isoEject: (name: string) => action(name, 'iso_eject'),
    snapshots: (name: string) => json<Snapshot[]>(`${vm(name)}/snapshots`),
    snapshotCreate: (name: string, snapshot: string) => action<unknown>(name, 'snapshot_create', { snapshot }, 300_000),
    snapshotRestore: (name: string, snapshot: string) => action<unknown>(name, 'snapshot_restore', { snapshot }, 300_000),
    snapshotDelete: (name: string, snapshot: string) => action<unknown>(name, 'snapshot_delete', { snapshot }, 300_000),
    typeText: (name: string, text: string) => action<{ typed: number }>(name, 'type_text', { text }),
    sendKeys: (name: string, keys: string[]) => action<{ sent: number }>(name, 'send_keys', { keys }),
    isos: () => listOr<IsoInfo>('/api/v1/isos', 'iso_list'),
    isoCatalog: () => listOr<CatalogEntry>('/api/v1/isos/catalog', 'iso_catalog'),
    isoAdd: (src: string) => json<IsoInfo | { status: 'downloading'; src: string }>('/api/v1/isos', { body: { src } }),
    rpc,
    /** The VM's screen right now as raw PNG bytes. */
    async screenshotBytes(name: string): Promise<Uint8Array> {
      const res = await raw(`${vm(name)}/screenshot.png`, { timeoutMs: 10_000 });
      return new Uint8Array(await res.arrayBuffer());
    },
    /**
     * The VM's screen as a data: URI an <Image> can show. Fetched here (not by Image) because the
     * request needs the Bearer header. Uses FileReader where there is one (React Native, browsers).
     */
    async screenshotDataUri(name: string): Promise<string> {
      const res = await raw(`${vm(name)}/screenshot.png`, { timeoutMs: 10_000 });
      const FR = (globalThis as { FileReader?: typeof FileReader }).FileReader;
      if (FR) {
        const blob = await res.blob();
        const uri = await new Promise<string>((resolve, reject) => {
          const r = new FR();
          r.onloadend = () => (typeof r.result === 'string' ? resolve(r.result) : reject(new ApiError('could not read the screenshot', 0)));
          r.onerror = () => reject(new ApiError('could not read the screenshot', 0));
          r.readAsDataURL(blob);
        });
        return uri.replace(/^data:[^;,]*/, 'data:image/png');
      }
      return 'data:image/png;base64,' + base64(new Uint8Array(await res.arrayBuffer()));
    },
    /** Health (no auth) then host (auth): proves both the URL and the key. */
    async validate(): Promise<{ health: Health; host: HostInfo }> {
      const health = await json<Health>('/api/health', { timeoutMs: 8000 }, false);
      if (health?.name !== 'hqvm') throw new ApiError(`${base} answered, but it is not an hqvm server`, 0);
      try {
        return { health, host: await json<HostInfo>('/api/v1/host', { timeoutMs: 8000 }) };
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) throw new ApiError('the server refused this key. Copy it again from the machine running hqvm.', 401);
        throw e;
      }
    },
  };
}
export type Api = ReturnType<typeof createApi>;

export const fmtBytes = (n: number): string => {
  if (!Number.isFinite(n)) return '?';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
};
export const fmtMem = (mb: number): string => (mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
export const baseName = (p: string | null): string => (p ? p.split('/').pop() || p : '');
