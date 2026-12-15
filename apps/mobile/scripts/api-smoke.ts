// Read-only check of src/api.ts against a live hqvm server.
//   HQVM_URL=http://127.0.0.1:7780 HQVM_KEY=hqvm_... npm run test:api
import { createApi, parseConnectionLink, consoleUrl, ApiError } from '../src/api.ts';

const url = process.env.HQVM_URL || 'http://127.0.0.1:7780';
const key = process.env.HQVM_KEY || '';
const api = createApi({ url, key });
const ok = (label: string, v: unknown) => console.log(`ok   ${label}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const must = (cond: boolean, msg: string) => { if (!cond) throw new Error('FAIL ' + msg); };

const link = parseConnectionLink(`${url}/#key=${key}`);
must(link?.url === url && link?.key === key, 'parseConnectionLink');
ok('parseConnectionLink', { url: link!.url, key: link!.key.slice(0, 9) + '...' });

const { health, host } = await api.validate();
ok('health', health);
ok('host', { hostname: host.hostname, kvm: host.kvm, cpus: host.cpus, memoryMb: host.memoryMb, vms: host.vms, running: host.running });

const vms = await api.vms();
ok('vms', vms.map((v) => ({ name: v.name, state: v.state, cpus: v.cpus, memoryMb: v.memoryMb, forwards: v.forwards })));

const stats = await api.stats();
ok('stats', Object.fromEntries(Object.entries(stats.history).map(([n, h]) => [n, { points: h.length, last: h[h.length - 1] }])));

ok('isos', (await api.isos()).map((i) => `${i.name} (${i.status}, ${i.bytes} bytes)`));
ok('isoCatalog', (await api.isoCatalog()).map((c) => c.id));

const running = vms.find((v) => v.state === 'running');
if (running) {
  ok('vm', (await api.vm(running.name)).name);
  ok('snapshots', await api.snapshots(running.name));
  const png = await api.screenshotBytes(running.name);
  const sig = [...png.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
  must(sig === '89 50 4e 47 0d 0a 1a 0a', 'screenshot is not a PNG: ' + sig);
  const w = new DataView(png.buffer).getUint32(16), h = new DataView(png.buffer).getUint32(20);
  ok('screenshot', `${png.length} bytes, PNG signature ${sig}, ${w}x${h}`);
  const uri = await api.screenshotDataUri(running.name);
  must(uri.startsWith('data:image/png;base64,iVBORw0KGgo'), 'data URI');
  ok('screenshotDataUri', uri.slice(0, 40) + `... (${uri.length} chars)`);
  ok('consoleUrl', consoleUrl({ url, key: 'hqvm_REDACTED' }, running.name));
} else console.log('skip screenshot: no running VM');

for (const [label, fn] of [
  ['bad key -> 401', () => createApi({ url, key: 'wrong' }).validate()],
  ['missing VM -> 404', () => api.vm('no-such-vm-xyz')],
  ['dead server -> status 0', () => createApi({ url: 'http://127.0.0.1:9', key }).validate()],
] as const) {
  try { await fn(); must(false, label + ' did not throw'); } catch (e) {
    must(e instanceof ApiError, label + ' threw a non-ApiError: ' + e);
    ok(label, `ApiError(${(e as ApiError).status}) ${(e as ApiError).message}`);
  }
}
console.log('all checks passed');
