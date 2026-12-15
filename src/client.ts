// A client is "call an op by name". Local runs it in-process; remote posts to an hqvm server.
import fs from 'node:fs';
import path from 'node:path';
import { call } from './ops.ts';
import { configDir } from './paths.ts';

export interface StatsReply { host: any; history: Record<string, { ts: number; cpuPct: number; rssMb: number }[]> }
export interface Client { call<T = any>(op: string, args?: Record<string, unknown>): Promise<T>; stats(): Promise<StatsReply>; where: string }

export function remoteFile() { return path.join(configDir(), 'remote.json'); }
export function savedRemote(): { url: string; key: string } | null {
  try { return JSON.parse(fs.readFileSync(remoteFile(), 'utf8')); } catch { return null; }
}

export async function localClient(): Promise<Client> {
  const core = await import('./core.ts');
  const sampler = new core.Sampler();
  return {
    where: 'local',
    call: (op, args) => call(op, args) as Promise<any>,
    stats: async () => { await sampler.tick(); return { host: await core.host(), history: Object.fromEntries(sampler.history) }; },
  };
}

export function remoteClient(url: string, key: string): Client {
  const base = url.replace(/\/+$/, '');
  const req = async (p: string, init?: RequestInit) => {
    const res = await fetch(base + p, { ...init, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(init?.headers || {}) } });
    const body: any = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  };
  return {
    where: base,
    call: async (op, args) => (await req('/api/v1/rpc', { method: 'POST', body: JSON.stringify({ op, args: args ?? {} }) })).result,
    stats: () => req('/api/v1/stats'),
  };
}

/** Every call runs on a W3BS Fleet machine through `w3bs fleet run`. */
export function fleetClient(machine: string): Client {
  return {
    where: `fleet:${machine}`,
    call: (op, args) => call('fleet_call', { machine, op, args: args ?? {} }) as Promise<any>,
    stats: async () => ({ host: await call('fleet_call', { machine, op: 'host' }), history: {} }),
  };
}

/** Flags, then env (HQVM_URL + HQVM_KEY), then `hqvm login`'s saved server, else this machine. */
export async function pickClient(o: { url?: string; key?: string; local?: boolean; on?: string } = {}): Promise<Client> {
  if (o.local) return localClient();
  if (o.on) return fleetClient(o.on);
  const url = o.url || process.env.HQVM_URL;
  const key = o.key || process.env.HQVM_KEY;
  if (url) { if (!key) throw new Error('a remote server needs a key: --key or HQVM_KEY'); return remoteClient(url, key); }
  const saved = savedRemote();
  if (saved) return remoteClient(saved.url, saved.key);
  return localClient();
}
