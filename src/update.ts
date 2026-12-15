// `hqvm update`: find the newest release on npm and install it with whatever installed this copy.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PKG = '@profullstack/hqvm';

/** True when version `a` is newer than `b` (plain x.y.z; a pre-release tail is ignored). */
export function newer(a: string, b: string): boolean {
  const n = (v: string) => v.replace(/^v/, '').split('-')[0].split('.').map((x) => Number(x) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); }
  return false;
}

export type Install =
  | { kind: 'global'; cmd: string; args: (version: string) => string[] }
  | { kind: 'manual'; how: string };

/** Work out how this copy was installed from where its files live. */
export function installOf(file: string): Install {
  const p = file.replace(/\\/g, '/');
  if (/app\.asar|\/resources\/(app|cli)\//i.test(p)) return { kind: 'manual', how: 'This copy ships inside the hqvm desktop app. Install the new desktop release from https://github.com/profullstack/hqvm/releases' };
  if (!p.includes('/node_modules/')) return { kind: 'manual', how: 'This copy runs from a source checkout. Update it with: git pull && npm install && npm run build' };
  if (p.includes('/_npx/')) return { kind: 'manual', how: `npx fetched this copy. Run the newest with: npx ${PKG}@latest` };
  if (p.includes('/.bun/')) return { kind: 'global', cmd: 'bun', args: (v) => ['add', '-g', `${PKG}@${v}`] };
  if (/\/pnpm\//.test(p)) return { kind: 'global', cmd: 'pnpm', args: (v) => ['add', '-g', `${PKG}@${v}`] };
  if (/\/(lib\/)?node_modules\/@profullstack\/hqvm\//.test(p) && !/\/node_modules\/.*\/node_modules\/@profullstack\/hqvm\//.test(p) && isGlobal(p)) return { kind: 'global', cmd: 'npm', args: (v) => ['install', '-g', `${PKG}@${v}`] };
  return { kind: 'manual', how: `This copy is a dependency of a project. Update it there: npm install ${PKG}@latest` };
}
// A global npm install has no package.json beside its node_modules; a project does.
function isGlobal(p: string): boolean {
  const root = p.slice(0, p.indexOf('/node_modules/'));
  return !fs.existsSync(root + '/package.json');
}

export async function latestVersion(fetcher: typeof fetch = fetch): Promise<string> {
  const res = await fetcher(`https://registry.npmjs.org/${PKG.replace('/', '%2F')}/latest`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`could not reach the npm registry (HTTP ${res.status})`);
  const v = ((await res.json()) as any).version;
  if (typeof v !== 'string') throw new Error('the npm registry gave no version');
  return v;
}

export interface UpdateResult { current: string; latest: string; updated: boolean; upToDate: boolean; how?: string }

export async function update(current: string, o: { check?: boolean; file?: string; log?: (s: string) => void } = {}): Promise<UpdateResult> {
  const log = o.log ?? (() => {});
  const latest = await latestVersion();
  if (!newer(latest, current)) return { current, latest, updated: false, upToDate: true };
  const inst = installOf(o.file ?? fs.realpathSync(fileURLToPath(import.meta.url)));
  if (inst.kind === 'manual') return { current, latest, updated: false, upToDate: false, how: inst.how };
  const line = `${inst.cmd} ${inst.args(latest).join(' ')}`;
  if (o.check) return { current, latest, updated: false, upToDate: false, how: `Run: hqvm update   (or: ${line})` };
  log(`updating ${current} -> ${latest}: ${line}`);
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(inst.cmd, inst.args(latest), { stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' });
    child.on('error', (e: any) => reject(new Error(e.code === 'ENOENT' ? `${inst.cmd} is not on PATH. Run it yourself: ${line}` : e.message)));
    child.on('exit', (c) => resolve(c ?? 1));
  });
  if (code !== 0) throw new Error(`${line} failed (exit ${code}). If it is a permissions error, run it with the account that installed hqvm.`);
  return { current, latest, updated: true, upToDate: false };
}
