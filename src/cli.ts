#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { Command } from 'commander';
import { pickClient, remoteFile, savedRemote } from './client.ts';
import type { Client } from './client.ts';
import { configDir, ensureDirs } from './paths.ts';
import { VERSION } from './version.ts';
import { parseMb, parseGb, parseForward } from './parse.ts';
import { reporter } from './progress.ts';

const program = new Command();
program.name('hqvm').description('QEMU VM manager: CLI, TUI, MCP, API and PWA in one binary.').version(VERSION)
  .option('--url <url>', 'talk to a remote hqvm server (or HQVM_URL)')
  .option('--key <key>', 'key for the remote server (or HQVM_KEY)')
  .option('--on <machine>', 'run on a machine in your W3BS Fleet (w3bs.org/fleet), e.g. --on apps.buffalo')
  .option('--local', 'ignore any saved remote and manage this machine')
  .option('--json', 'print JSON');

const client = (): Promise<Client> => pickClient(program.opts());
const json = () => !!program.opts().json;
const out = (v: unknown) => console.log(JSON.stringify(v, null, 2));

/**
 * Run a call that may download an ISO, drawing a progress bar on stderr while it does.
 * Local: the ISO store reports bytes as they land. Remote server: its ISO list is polled.
 * Fleet (--on): each look costs one of 10 runs a minute, so it only says a download started.
 */
async function withProgress<T>(c: Client, mayDownload: boolean, run: () => Promise<T>): Promise<T> {
  if (json()) return run();
  if (c.where.startsWith('fleet:')) {
    if (mayDownload) console.error(`downloading ISO on ${c.where.slice(6)}...`);
    return run();
  }
  const bar = reporter();
  let stop = () => {};
  if (c.where === 'local') {
    stop = (await import('./isos.ts')).onIsoProgress((p) => bar.update(p));
  } else if (mayDownload) {
    // Only ISOs that start downloading after this call are ours to report.
    const before = new Set<string>();
    let primed = false, busy = false;
    const look = async () => {
      if (busy) return;
      busy = true;
      try {
        const l: any[] = await c.call('iso_list');
        const live = l.filter((i) => i.status === 'downloading');
        if (!primed) { primed = true; for (const i of live) before.add(i.name); }
        const mine = live.find((i) => !before.has(i.name));
        if (mine) bar.update({ name: mine.name, got: mine.bytes || 0, total: mine.total || 0, pct: mine.progress });
      } catch { /* the call itself reports real errors */ } finally { busy = false; }
    };
    await look();
    const timer = setInterval(look, 1000);
    stop = () => clearInterval(timer);
  }
  try { return await run(); } finally { stop(); bar.done(); }
}
/** True when `src` is something the ISO store fetches (a URL or a catalog id), not a file already on disk. */
const fetched = (src?: string) => !!src && (/^https?:\/\//i.test(src) || /^[a-z0-9][a-z0-9-]*$/.test(src));

const collect = (v: string, acc: string[]) => [...acc, v];
const bytes = (n: number) => n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + 'G' : n >= 1 << 20 ? (n / (1 << 20)).toFixed(0) + 'M' : n + 'B';

function table(rows: string[][]) {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  for (const r of rows) console.log(r.map((c, i) => (c ?? '').padEnd(w[i])).join('  ').trimEnd());
}
function showVm(v: any) {
  if (json()) return out(v);
  console.log(`${v.name}  ${v.state}  ${v.cpus} cpu  ${v.memoryMb} MB  ${v.diskGb} GB disk (${bytes(v.diskBytes)} used)  ${v.firmware}${v.compat ? '  compat' : ''}  ${v.accel}`);
  console.log(`  iso:  ${v.iso || '(none)'}   boot: ${v.boot}`);
  if (v.forwards.length) console.log('  ports: ' + v.forwards.map((f: any) => `127.0.0.1:${f.host} -> ${f.guest}/${f.proto || 'tcp'}`).join(', '));
  if (v.notes) console.log(`  notes: ${v.notes}`);
}
const act = (fn: (...a: any[]) => Promise<void>) => async (...a: any[]) => {
  try { await fn(...a); } catch (e: any) { console.error(`hqvm: ${e.message || e}`); process.exitCode = 1; }
};
const simple = (name: string, op: string, desc: string) => program.command(`${name} <vm>`).description(desc).action(act(async (vm) => showVm(await (await client()).call(op, { name: vm }))));

program.command('ls').alias('list').description('list VMs').action(act(async () => {
  const vms = await (await client()).call('list');
  if (json()) return out(vms);
  if (!vms.length) return console.log('No VMs yet. Try: hqvm create demo --iso alpine --start');
  table([['NAME', 'STATE', 'CPU', 'MEM', 'DISK', 'ISO', 'PORTS'], ...vms.map((v: any) => [v.name, v.state, String(v.cpus), v.memoryMb + 'M', `${bytes(v.diskBytes)}/${v.diskGb}G`, v.iso ? v.iso.split('/').pop() : '-', v.forwards.map((f: any) => `${f.host}->${f.guest}`).join(',') || '-'])]);
}));

program.command('create <vm>').description('create a VM (give --iso to boot an installer or live ISO)')
  .option('-i, --iso <iso>', 'ISO to boot: file path, URL, name from "iso ls" or id from "iso catalog"')
  .option('-c, --cpus <n>', 'virtual CPUs', '2').option('-m, --memory <size>', 'memory, e.g. 2G or 512M', '2G').option('-d, --disk <gb>', 'disk size in GB', '20')
  .option('-b, --boot <order>', 'auto | disk | cdrom', 'auto').option('--uefi', 'UEFI firmware (OVMF) instead of BIOS')
  .option('--compat', 'SATA + e1000 + std VGA, for guests without virtio drivers (Windows installers)')
  .option('-p, --forward <host:guest>', 'forward a host port to the guest (repeatable)', collect, [])
  .option('--notes <text>').option('-s, --start', 'start it right away')
  .action(act(async (vm, o) => {
    const c = await client();
    showVm(await withProgress(c, fetched(o.iso), () => c.call('create', { name: vm, iso: o.iso, cpus: Number(o.cpus), memoryMb: parseMb(o.memory), diskGb: parseGb(o.disk), boot: o.boot, firmware: o.uefi ? 'uefi' : 'bios', compat: !!o.compat, forwards: o.forward.length ? o.forward.map(parseForward) : undefined, notes: o.notes, start: !!o.start })));
  }));

simple('start', 'start', 'start a VM');
program.command('stop <vm>').description('graceful shutdown (ACPI), hard power-off after the timeout').option('-t, --timeout <sec>', 'seconds to wait', '60').option('-f, --force', 'power off now')
  .action(act(async (vm, o) => showVm(await (await client()).call('stop', { name: vm, timeoutSec: Number(o.timeout), force: !!o.force }))));
simple('kill', 'kill', 'power off immediately');
simple('pause', 'pause', 'freeze a running VM');
simple('resume', 'resume', 'resume a paused VM');
simple('reset', 'reset', 'hard reset');
simple('info', 'get', 'show one VM');
program.command('rm <vm>').description('delete a VM and its disk').option('-f, --force', 'kill it first if running').action(act(async (vm, o) => { const r = await (await client()).call('remove', { name: vm, force: !!o.force }); json() ? out(r) : console.log(`removed ${r.removed}`); }));
program.command('set <vm>').description('change settings (hardware changes apply on next start)')
  .option('-c, --cpus <n>').option('-m, --memory <size>').option('-b, --boot <order>', 'auto | disk | cdrom').option('--firmware <fw>', 'bios | uefi').option('--compat').option('--no-compat')
  .option('-p, --forward <host:guest>', 'replace the port forwards (repeatable)', collect, []).option('--notes <text>')
  .action(act(async (vm, o) => showVm(await (await client()).call('update', { name: vm, cpus: o.cpus ? Number(o.cpus) : undefined, memoryMb: o.memory ? parseMb(o.memory) : undefined, boot: o.boot, firmware: o.firmware, compat: o.compat, notes: o.notes, forwards: o.forward.length ? o.forward.map(parseForward) : undefined }))));
program.command('clone <vm> <to>').description('copy a stopped VM').action(act(async (vm, to) => showVm(await (await client()).call('clone', { name: vm, to }))));
program.command('resize <vm> <gb>').description('grow a stopped VM\'s disk').action(act(async (vm, gb) => showVm(await (await client()).call('resize', { name: vm, diskGb: parseGb(gb) }))));

const iso = program.command('iso').description('ISO store and CD drive');
iso.command('ls').description('ISOs in the store').action(act(async () => {
  const l = await (await client()).call('iso_list');
  if (json()) return out(l);
  if (!l.length) return console.log('No ISOs yet. Try: hqvm iso catalog');
  table([['NAME', 'SIZE', 'STATUS'], ...l.map((i: any) => [i.name, bytes(i.bytes), i.status === 'downloading' ? `downloading ${i.progress}%` : 'ready'])]);
}));
iso.command('catalog').description('installer ISOs usable by id').action(act(async () => { const l = await (await client()).call('iso_catalog'); json() ? out(l) : table([['ID', 'TITLE'], ...l.map((i: any) => [i.id, i.title])]); }));
iso.command('add <src>').description('add an ISO from a URL, catalog id or path').option('-n, --name <name>').action(act(async (src, o) => { const c = await client(); const r = await withProgress(c, fetched(src), () => c.call('iso_add', { src, name: o.name })); json() ? out(r) : console.log(`${r.name}  ${bytes(r.bytes)}`); }));
iso.command('rm <name>').description('delete an ISO from the store').action(act(async (name) => { const r = await (await client()).call('iso_remove', { name }); json() ? out(r) : console.log(`removed ${r.removed}`); }));
iso.command('attach <vm> <iso>').description('put an ISO in the CD drive (live on a running VM)').option('-b, --boot <order>', 'also set boot order: auto | disk | cdrom').action(act(async (vm, src, o) => { const c = await client(); showVm(await withProgress(c, fetched(src), () => c.call('iso_attach', { name: vm, iso: src, boot: o.boot }))); }));
iso.command('eject <vm>').description('eject the CD').action(act(async (vm) => showVm(await (await client()).call('iso_eject', { name: vm }))));

const snap = program.command('snap').description('snapshots');
const showSnaps = (l: any[]) => json() ? out(l) : l.length ? table([['NAME', 'DATE', 'MEMORY'], ...l.map((s) => [s.name, s.date, s.vmStateBytes ? bytes(s.vmStateBytes) : '-'])]) : console.log('no snapshots');
snap.command('ls <vm>').action(act(async (vm) => showSnaps(await (await client()).call('snapshots', { name: vm }))));
snap.command('create <vm> <snapshot>').action(act(async (vm, s) => showSnaps(await (await client()).call('snapshot_create', { name: vm, snapshot: s }))));
snap.command('restore <vm> <snapshot>').action(act(async (vm, s) => showSnaps(await (await client()).call('snapshot_restore', { name: vm, snapshot: s }))));
snap.command('rm <vm> <snapshot>').action(act(async (vm, s) => showSnaps(await (await client()).call('snapshot_delete', { name: vm, snapshot: s }))));

program.command('screenshot <vm>').description('save a PNG of the VM screen').option('-o, --out <file>').action(act(async (vm, o) => {
  const r = await (await client()).call('screenshot', { name: vm });
  const file = o.out || `${vm}.png`;
  fs.writeFileSync(file, Buffer.from(r.base64, 'base64'));
  json() ? out({ file }) : console.log(file);
}));
program.command('type <vm> <text>').description('type text into the VM (use \\n for Enter)').action(act(async (vm, text) => { const r = await (await client()).call('type_text', { name: vm, text: text.replace(/\\n/g, '\n').replace(/\\t/g, '\t') }); json() ? out(r) : console.log(`typed ${r.typed} keys`); }));
program.command('keys <vm> <combo...>').description('press key combos, e.g. ctrl-alt-delete ret f2').action(act(async (vm, combo) => { const r = await (await client()).call('send_keys', { name: vm, keys: combo }); json() ? out(r) : console.log(`sent ${r.sent}`); }));
program.command('copy <vm>').description("print the text on the VM's clipboard (pipe it into your own, e.g. | wl-copy)").action(act(async (vm) => { const r = await (await client()).call('clipboard_get', { name: vm }); json() ? out(r) : process.stdout.write(r.text); }));
program.command('paste <vm> [text]').description("put text on the VM's clipboard (from the argument, or stdin)").action(act(async (vm, text) => {
  const t = text ?? fs.readFileSync(0, 'utf8');
  const r = await (await client()).call('clipboard_set', { name: vm, text: t });
  json() ? out(r) : console.log(`${r.set} characters on the clipboard of ${vm}`);
}));
program.command('serial <vm>').description('tail the serial console log').option('-n, --lines <n>', 'lines', '80').action(act(async (vm, o) => { const r = await (await client()).call('serial', { name: vm, lines: Number(o.lines) }); json() ? out(r) : console.log(r.text); }));
program.command('ssh <vm> [user]').description('ssh into the VM through its forward to guest port 22').action(act(async (vm, user) => {
  const c = await client();
  if (c.where !== 'local') throw new Error('ssh works on the machine that runs the VM (forwards listen on its 127.0.0.1)');
  const v = await c.call('get', { name: vm });
  const fw = v.forwards.find((f: any) => f.guest === 22);
  if (!fw) throw new Error(`"${vm}" has no forward to guest port 22: hqvm set ${vm} -p 22`);
  spawn('ssh', ['-p', String(fw.host), '-o', 'StrictHostKeyChecking=accept-new', `${user || process.env.USER || 'root'}@127.0.0.1`], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
}));
program.command('host').description('host facts: KVM, QEMU, CPU, memory').action(act(async () => {
  const h = await (await client()).call('host');
  if (json()) return out(h);
  console.log(`${h.hostname}: ${h.qemu || 'QEMU NOT FOUND (install qemu-system-x86)'}\n  accel: ${h.accel === 'tcg' ? 'tcg (no hardware acceleration: VMs will be slow; on Linux add yourself to the kvm group)' : h.accel}   cpus: ${h.cpus}   memory: ${h.freeMemoryMb}/${h.memoryMb} MB free   load: ${h.load.join(' ')}\n  vms: ${h.running} running of ${h.vms}   data: ${h.home}`);
}));

const fl = program.command('fleet').description('your W3BS Fleet (w3bs.org/fleet): see which machines can run VMs, install hqvm on them');
const local = () => pickClient({ local: true });
const showStatus = (s: any) => json() ? out(s) : console.log(`${s.machine}: hqvm ${s.hqvm || '-'}   ${s.qemu || 'no QEMU'}   kvm ${s.kvm ? 'yes' : 'no'}   node ${s.node || '-'}${s.vms != null ? `   vms ${s.running}/${s.vms} running` : ''}${s.hint ? `\n  -> ${s.hint}` : ''}`);
fl.command('ls').description('machines in your fleet').option('-s, --status', 'also probe each machine that allows commands for hqvm, QEMU and KVM').action(act(async (o) => {
  const c = await local();
  const ms = await c.call('fleet_list');
  const st: Record<string, any> = {};
  if (o.status) await Promise.all(ms.filter((m: any) => m.online && m.canRun).map(async (m: any) => { try { st[m.name] = await c.call('fleet_status', { machine: m.name }); } catch (e: any) { st[m.name] = { hint: e.message }; } }));
  if (json()) return out(ms.map((m: any) => ({ ...m, status: st[m.name] })));
  table([['MACHINE', 'ONLINE', 'RUN COMMANDS', ...(o.status ? ['HQVM', 'KVM', 'VMS', 'NOTE'] : [])], ...ms.map((m: any) => { const s = st[m.name]; return [m.name, m.online ? 'yes' : 'no', m.canRun ? 'yes' : 'no (grant at w3bs.org/fleet)', ...(o.status ? [s?.hqvm || '-', s ? (s.kvm ? 'yes' : 'no') : '-', s?.vms != null ? `${s.running}/${s.vms}` : '-', s?.hint || ''] : [])]; })]);
  if (!json()) console.log('\nRun any command on a machine: hqvm --on <machine> ls | create | start ...');
}));
fl.command('status <machine>').description('hqvm, QEMU and KVM on one machine').action(act(async (m) => showStatus(await (await local()).call('fleet_status', { machine: m }))));
fl.command('install <machine>').description('install or upgrade hqvm on a fleet machine').action(act(async (m) => showStatus(await (await local()).call('fleet_install', { machine: m }))));
const showConn = (c: any) => json() ? out(c) : console.log(`CoinPay: ${c.coinpay ? `${c.coinpay.name || 'connected'} (${c.coinpay.sub})` : 'not connected  (hqvm connect coinpay)'}\nW3BS:    ${c.w3bs ? `@${c.w3bs.username}` : 'not connected  (hqvm connect w3bs)'}`);
program.command('connect [provider]').description('connect an account: coinpay (OAuth 2.1 sign-in to this hqvm) or w3bs (your fleet); no argument shows what is connected').action(act(async (provider) => {
  const cn = await import('./connect.ts');
  if (provider === 'coinpay') { const c = await cn.connectCoinpay(); if (!json()) console.error(`Connected CoinPay account ${c.name || c.sub}. "Sign in with CoinPay" now works on this machine's hqvm serve.`); }
  else if (provider === 'w3bs') { const w = await cn.connectW3bs(); if (!json()) console.error(`Connected W3BS account @${w.username}. Try: hqvm fleet ls --status`); }
  else if (provider) throw new Error(`unknown provider "${provider}": use coinpay or w3bs`);
  showConn(cn.connections());
}));
program.command('disconnect <provider>').description('disconnect coinpay or w3bs').action(act(async (provider) => showConn(await (await pickClient({ local: true })).call('disconnect', { provider }))));
program.command('whoami').description('connected accounts').action(act(async () => showConn(await (await client()).call('connections'))));
program.command('call <op> [json]').description('call any operation by name with JSON arguments; prints {"result": ...} or {"error": ...}').option('--b64 <base64>', 'arguments as base64 JSON')
  .action(async (op, js, o) => {
    try { console.log(JSON.stringify({ result: await (await client()).call(op, JSON.parse(o.b64 ? Buffer.from(o.b64, 'base64').toString('utf8') : js || '{}')) })); }
    catch (e: any) { console.log(JSON.stringify({ error: e.message || String(e) })); process.exitCode = 1; }
  });

program.command('serve').description('run the API, the PWA and MCP-over-HTTP').option('-p, --port <port>', 'port', process.env.HQVM_PORT || '7780').option('-H, --host <host>', 'bind address (0.0.0.0 to reach it from other devices)', process.env.HQVM_HOST || '127.0.0.1')
  .action(act(async (o) => {
    const { serve } = await import('./server.ts');
    const s = await serve({ port: Number(o.port), host: o.host });
    console.log(`hqvm ${VERSION} listening on ${s.url}\n  PWA:  ${s.url}/#key=${s.key}\n  API:  ${s.url}/api/v1   (Authorization: Bearer ${s.key})\n  MCP:  ${s.url}/mcp      (same Bearer key)`);
    if (o.host === '0.0.0.0' || o.host === '::') console.log('  Reachable from other devices on this network. The key is God Mode: put TLS in front of it before exposing it to the internet.');
  }));
program.command('tui').description('full-screen dashboard').action(act(async () => { const { runTui } = await import('./tui.ts'); await runTui(await client()); }));
program.command('mcp').description('MCP server on stdio (for Claude Code, Cursor and other agents)').action(act(async () => { const { runStdioMcp } = await import('./mcp.ts'); await runStdioMcp(await client()); }));
program.command('key').description('print this machine\'s API key').action(act(async () => { const { serverKey } = await import('./server.ts'); console.log(serverKey()); }));
program.command('login <url> <key>').description('manage a remote hqvm server by default').action(act(async (url, key) => {
  const { remoteClient } = await import('./client.ts');
  const h = await remoteClient(url, key).call('host');
  ensureDirs();
  fs.writeFileSync(remoteFile(), JSON.stringify({ url, key }) + '\n', { mode: 0o600 });
  console.log(`now managing ${h.hostname} at ${url} (hqvm logout to go back to this machine)`);
}));
program.command('logout').description('go back to managing this machine').action(act(async () => { const r = savedRemote(); fs.rmSync(remoteFile(), { force: true }); console.log(r ? `forgot ${r.url}` : 'not logged in to a remote'); }));
void configDir;

if (process.argv.length <= 2 && process.stdout.isTTY) process.argv.push('tui');
program.command('update').alias('upgrade').description('install the newest hqvm on this machine').option('--check', 'only say whether a newer version exists')
  .action(act(async (o) => {
    const { update } = await import('./update.ts');
    const r = await update(VERSION, { check: !!o.check, log: (s) => { if (!json()) console.error(s); } });
    if (json()) return out(r);
    if (r.upToDate) return console.log(`hqvm ${r.current} is the newest version`);
    if (r.updated) return console.log(`hqvm ${r.latest} installed (was ${r.current})`);
    console.log(`hqvm ${r.latest} is available (this is ${r.current})\n${r.how}`);
  }));
program.command('desktop [args...]').description('open the desktop app (downloads it on first use)').option('--update', 'download the newest build first').option('--path', 'print where the app is and do not open it')
  .action(act(async (args: string[], o) => {
    const d = await import('./desktop.ts');
    const say = (s: string) => { if (!json()) console.error(s); };
    let found = d.findDesktop();
    if (o.path && !o.update) {
      if (!found) throw new Error('the desktop app is not installed. Run: hqvm desktop');
      return json() ? out(found) : console.log(found.path);
    }
    const no = d.unsupported(process.platform, process.arch);
    // An installed app may still open (a display can be forwarded); only a download is refused outright.
    if (no && (!found || process.platform === 'linux')) throw new Error(no);
    if (!found || (o.update && found.kind !== 'installed' && found.kind !== 'self')) {
      const { reporter } = await import('./progress.ts');
      const bar = json() ? null : reporter();
      say(found ? 'checking for a newer desktop build' : 'the desktop app is not installed yet: downloading it');
      const got = await d.install({ onProgress: (p) => bar?.update(p) });
      bar?.done();
      if (!got.fresh) say(`hqvm desktop ${got.version} is already downloaded`);
      // macOS ships a disk image: installing is the drag to Applications, which is the user's to do.
      if (process.platform === 'darwin') {
        await d.launch(got);
        return json() ? out({ ...got, opened: 'installer' }) : console.log(`opened ${got.path}\nDrag hqvm to Applications, then run hqvm desktop again. First launch: right-click > Open (the app is not notarized).`);
      }
      found = got;
    } else if (o.update) say(`this copy is managed by ${found.kind === 'self' ? 'the app itself' : 'your package manager'}: get the new build from ${d.RELEASES}`);
    if (o.path) return json() ? out(found) : console.log(found.path);
    const r = await d.launch(found, args);
    json() ? out({ ...found, ...r }) : console.log(`hqvm desktop${found.version ? ' ' + found.version : ''} is open${r.pid ? ` (pid ${r.pid})` : ''}`);
  }));

program.parseAsync(process.argv, { from: 'node' });
