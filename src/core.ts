// hqvm core: drives qemu-system-* and qemu-img directly. No libvirt, no root.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { qmp, hmp } from './qmp.ts';
import * as qga from './qga.ts';
import { vmDir, vmsDir, ensureDirs } from './paths.ts';
import { resolveIso } from './isos.ts';

const run = promisify(execFile);

export interface Forward { host: number; guest: number; proto?: 'tcp' | 'udp' }
export type Boot = 'auto' | 'disk' | 'cdrom';
export interface VmConfig {
  name: string;
  cpus: number;
  memoryMb: number;
  diskGb: number;
  iso: string | null;
  boot: Boot;
  firmware: 'bios' | 'uefi';
  /** compat = SATA disk + e1000 NIC + std VGA, for guests without virtio drivers (Windows installers). */
  compat: boolean;
  forwards: Forward[];
  notes: string;
  createdAt: string;
}
export type VmState = 'running' | 'paused' | 'stopped';
export interface VmInfo extends VmConfig {
  state: VmState;
  pid: number | null;
  accel: Accel;
  diskBytes: number;
  startedAt: string | null;
}
export interface CreateOpts {
  name: string; cpus?: number; memoryMb?: number; diskGb?: number; iso?: string | null; boot?: Boot;
  firmware?: 'bios' | 'uefi'; compat?: boolean; forwards?: Forward[]; notes?: string; start?: boolean;
}
export interface Snapshot { name: string; date: string; vmStateBytes: number }
export interface Sample { ts: number; cpuTicks: number; rssBytes: number }

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const QEMU = () => process.env.HQVM_QEMU || 'qemu-system-x86_64';
const QEMU_IMG = () => process.env.HQVM_QEMU_IMG || 'qemu-img';
const f = (name: string, file: string) => path.join(vmDir(name), file);

function checkName(name: string) {
  if (!NAME_RE.test(name || '')) throw new Error(`bad VM name "${name}": use a-z, 0-9, dot, dash, underscore (max 63, starting with a letter or digit)`);
}
function load(name: string): VmConfig {
  checkName(name);
  const p = f(name, 'vm.json');
  if (!fs.existsSync(p)) throw new Error(`no VM named "${name}"`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function save(cfg: VmConfig) {
  fs.writeFileSync(f(cfg.name, 'vm.json'), JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
}

export function hasKvm(): boolean {
  try { fs.accessSync('/dev/kvm', fs.constants.R_OK | fs.constants.W_OK); return true; } catch { return false; }
}
export type Accel = 'kvm' | 'hvf' | 'tcg';
/** KVM on Linux, Hypervisor.framework on an Intel Mac (x86 guests cannot use it on Apple silicon), else software emulation. */
export function accel(): Accel {
  if (process.env.HQVM_ACCEL === 'kvm' || process.env.HQVM_ACCEL === 'hvf' || process.env.HQVM_ACCEL === 'tcg') return process.env.HQVM_ACCEL;
  if (hasKvm()) return 'kvm';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'hvf';
  return 'tcg';
}

function pidOf(name: string): number | null {
  try {
    const pid = Number(fs.readFileSync(f(name, 'pid'), 'utf8').trim());
    if (!pid) return null;
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return cmd.includes('qemu') && cmd.includes(vmDir(name)) ? pid : null;
  } catch {
    // Not Linux (no /proc): fall back to a signal probe.
    try {
      const pid = Number(fs.readFileSync(f(name, 'pid'), 'utf8').trim());
      if (pid && !fs.existsSync('/proc')) { process.kill(pid, 0); return pid; }
    } catch { /* not running */ }
    return null;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}

async function info(name: string): Promise<VmInfo> {
  const cfg = load(name);
  const pid = pidOf(name);
  let state: VmState = pid ? 'running' : 'stopped';
  if (pid) {
    try { const s = await qmp<{ status: string }>(f(name, 'qmp.sock'), 'query-status', undefined, 3000); if (s.status === 'paused') state = 'paused'; } catch { /* booting */ }
  }
  let diskBytes = 0, startedAt: string | null = null;
  try { diskBytes = fs.statSync(f(name, 'disk.qcow2')).blocks * 512; } catch { /* none */ }
  if (pid) try { startedAt = fs.statSync(f(name, 'pid')).mtime.toISOString(); } catch { /* none */ }
  return { ...cfg, state, pid, accel: accel(), diskBytes, startedAt };
}

export async function list(): Promise<VmInfo[]> {
  ensureDirs();
  const names = fs.readdirSync(vmsDir()).filter((n) => fs.existsSync(f(n, 'vm.json'))).sort();
  return Promise.all(names.map(info));
}
export const get = (a: { name: string }) => info(a.name);

export async function create(o: CreateOpts, onProgress?: (pct: number) => void): Promise<VmInfo> {
  ensureDirs();
  checkName(o.name);
  if (fs.existsSync(vmDir(o.name))) throw new Error(`a VM named "${o.name}" already exists`);
  const iso = o.iso ? await resolveIso(o.iso, onProgress) : null;
  const forwards: Forward[] = [];
  for (const fw of o.forwards ?? [{ host: 0, guest: 22 }]) forwards.push({ host: fw.host || (await freePort()), guest: fw.guest, proto: fw.proto || 'tcp' });
  const cfg: VmConfig = {
    name: o.name,
    cpus: clamp(o.cpus ?? 2, 1, os.cpus().length),
    memoryMb: Math.max(128, o.memoryMb ?? 2048),
    diskGb: Math.max(1, o.diskGb ?? 20),
    iso, boot: o.boot ?? 'auto', firmware: o.firmware ?? 'bios', compat: !!o.compat,
    forwards, notes: o.notes ?? '', createdAt: new Date().toISOString(),
  };
  fs.mkdirSync(vmDir(o.name), { recursive: true, mode: 0o700 });
  try {
    await run(QEMU_IMG(), ['create', '-f', 'qcow2', f(o.name, 'disk.qcow2'), `${cfg.diskGb}G`]);
    save(cfg);
  } catch (e) {
    fs.rmSync(vmDir(o.name), { recursive: true, force: true });
    throw e;
  }
  if (o.start) await start({ name: o.name });
  return info(o.name);
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.floor(n)));

function ovmf(): { code: string; vars: string } {
  const dirs = ['/usr/share/OVMF', '/usr/share/edk2/ovmf', '/usr/share/edk2/x64', '/usr/share/qemu', '/opt/homebrew/share/qemu', '/usr/local/share/qemu'];
  const codes = ['OVMF_CODE_4M.fd', 'OVMF_CODE.fd', 'OVMF_CODE.4m.fd', 'edk2-x86_64-code.fd'];
  const varss = ['OVMF_VARS_4M.fd', 'OVMF_VARS.fd', 'OVMF_VARS.4m.fd', 'edk2-i386-vars.fd'];
  for (const d of dirs) for (let i = 0; i < codes.length; i++) {
    if (fs.existsSync(path.join(d, codes[i])) && fs.existsSync(path.join(d, varss[i]))) return { code: path.join(d, codes[i]), vars: path.join(d, varss[i]) };
  }
  throw new Error('UEFI firmware (OVMF) not found: install the "ovmf" package, or create the VM with firmware "bios"');
}

/** The qemu command line for a VM. Exported so tests can check it without starting anything. */
export function qemuArgs(cfg: VmConfig, acc: Accel = accel()): string[] {
  const n = cfg.name;
  const bootDisk = cfg.boot === 'cdrom' ? 2 : 1;
  const bootCd = cfg.boot === 'cdrom' ? 1 : 2;
  const a = [
    '-name', n, '-machine', `q35,accel=${acc}`, '-cpu', acc === 'tcg' ? 'max' : 'host',
    '-smp', String(cfg.cpus), '-m', String(cfg.memoryMb),
    '-drive', `if=none,id=hd0,file=${f(n, 'disk.qcow2')},format=qcow2,discard=unmap`,
    '-device', `${cfg.compat ? 'ide-hd' : 'virtio-blk-pci'},drive=hd0,bootindex=${bootDisk}`,
    '-drive', `if=none,id=cd0,media=cdrom,readonly=on${cfg.iso ? `,file=${cfg.iso},format=raw` : ''}`,
    // On q35 each ich9-AHCI port is a separate single-unit `ide.N` bus, so the disk (ide.0)
    // and CD cannot share a bus. Pin the CD to ide.1 or qemu fails: "Can't create IDE unit 1".
    '-device', `ide-cd,drive=cd0,id=cdrom0,bus=ide.1${cfg.boot === 'disk' ? '' : `,bootindex=${bootCd}`}`,
    '-netdev', 'user,id=n0' + cfg.forwards.map((w) => `,hostfwd=${w.proto || 'tcp'}:127.0.0.1:${w.host}-:${w.guest}`).join(''),
    '-device', `${cfg.compat ? 'e1000' : 'virtio-net-pci'},netdev=n0`,
    '-device', cfg.compat ? 'VGA' : 'virtio-vga',
    '-usb', '-device', 'usb-tablet', '-device', 'virtio-rng-pci', '-rtc', 'base=utc',
    '-vnc', `unix:${f(n, 'vnc.sock')}`,
    '-qmp', `unix:${f(n, 'qmp.sock')},server=on,wait=off`,
    // Guest agent channel (qemu-guest-agent in the guest answers on it): the shared clipboard.
    '-device', 'virtio-serial-pci', '-chardev', `socket,id=qga0,path=${f(n, 'qga.sock')},server=on,wait=off`,
    '-device', 'virtserialport,chardev=qga0,name=org.qemu.guest_agent.0',
    '-serial', `file:${f(n, 'serial.log')}`,
    '-pidfile', f(n, 'pid'), '-daemonize',
  ];
  if (cfg.firmware === 'uefi') {
    a.push('-drive', `if=pflash,format=raw,readonly=on,file=${ovmf().code}`, '-drive', `if=pflash,format=qcow2,file=${f(n, 'vars.qcow2')}`);
  }
  return a;
}

export async function start(a: { name: string }): Promise<VmInfo> {
  const cfg = load(a.name);
  if (pidOf(a.name)) return info(a.name);
  if (cfg.iso && !fs.existsSync(cfg.iso)) throw new Error(`ISO is missing: ${cfg.iso} (eject it or attach another)`);
  if (cfg.firmware === 'uefi' && !fs.existsSync(f(a.name, 'vars.qcow2'))) {
    await run(QEMU_IMG(), ['convert', '-O', 'qcow2', ovmf().vars, f(a.name, 'vars.qcow2')]);
  }
  for (const s of ['qmp.sock', 'qga.sock', 'vnc.sock', 'pid']) fs.rmSync(f(a.name, s), { force: true });
  const args = qemuArgs(cfg);
  await new Promise<void>((resolve, reject) => {
    const p = spawn(QEMU(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => reject(new Error(`could not run ${QEMU()}: ${e.message} (is QEMU installed?)`)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`qemu failed to start: ${err.trim() || `exit ${code}`}`))));
  });
  return info(a.name);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function running(name: string): string {
  load(name);
  if (!pidOf(name)) throw new Error(`VM "${name}" is not running`);
  return f(name, 'qmp.sock');
}

/** Graceful ACPI shutdown; after timeoutSec (default 60) the VM is powered off hard. */
export async function stop(a: { name: string; timeoutSec?: number; force?: boolean }): Promise<VmInfo> {
  load(a.name);
  const pid = pidOf(a.name);
  if (!pid) return info(a.name);
  const sock = f(a.name, 'qmp.sock');
  if (!a.force) {
    try { await qmp(sock, 'system_powerdown'); } catch { /* fall through to quit */ }
    const until = Date.now() + (a.timeoutSec ?? 60) * 1000;
    while (Date.now() < until && pidOf(a.name)) await sleep(500);
  }
  if (pidOf(a.name)) {
    try { await qmp(sock, 'quit', undefined, 5000); } catch { /* socket gone */ }
    for (let i = 0; i < 20 && pidOf(a.name); i++) await sleep(250);
    if (pidOf(a.name)) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    await sleep(200);
  }
  return info(a.name);
}
export const kill = (a: { name: string }) => stop({ name: a.name, force: true });
export async function pause(a: { name: string }) { await qmp(running(a.name), 'stop'); return info(a.name); }
export async function resume(a: { name: string }) { await qmp(running(a.name), 'cont'); return info(a.name); }
export async function reset(a: { name: string }) { await qmp(running(a.name), 'system_reset'); return info(a.name); }

export async function remove(a: { name: string; force?: boolean }): Promise<{ removed: string }> {
  load(a.name);
  if (pidOf(a.name)) {
    if (!a.force) throw new Error(`VM "${a.name}" is running: stop it first or pass force`);
    await kill(a);
  }
  fs.rmSync(vmDir(a.name), { recursive: true, force: true });
  return { removed: a.name };
}

/** Change settings. CPU, memory, firmware, compat and forwards apply on the next start. */
export async function update(a: { name: string; cpus?: number; memoryMb?: number; boot?: Boot; notes?: string; forwards?: Forward[]; compat?: boolean; firmware?: 'bios' | 'uefi' }): Promise<VmInfo> {
  const cfg = load(a.name);
  if (a.cpus != null) cfg.cpus = clamp(a.cpus, 1, os.cpus().length);
  if (a.memoryMb != null) cfg.memoryMb = Math.max(128, Math.floor(a.memoryMb));
  if (a.boot) cfg.boot = a.boot;
  if (a.notes != null) cfg.notes = a.notes;
  if (a.compat != null) cfg.compat = a.compat;
  if (a.firmware) cfg.firmware = a.firmware;
  if (a.forwards) {
    cfg.forwards = [];
    for (const fw of a.forwards) cfg.forwards.push({ host: fw.host || (await freePort()), guest: fw.guest, proto: fw.proto || 'tcp' });
  }
  save(cfg);
  return info(a.name);
}

/** Attach an ISO (path, URL, store name or catalog id). Works on a running VM: the CD changes live. */
export async function attachIso(a: { name: string; iso: string; boot?: Boot }, onProgress?: (pct: number) => void): Promise<VmInfo> {
  const cfg = load(a.name);
  const iso = await resolveIso(a.iso, onProgress);
  if (pidOf(a.name)) await qmp(f(a.name, 'qmp.sock'), 'blockdev-change-medium', { id: 'cdrom0', filename: iso, format: 'raw' });
  cfg.iso = iso;
  if (a.boot) cfg.boot = a.boot;
  save(cfg);
  return info(a.name);
}
export async function ejectIso(a: { name: string }): Promise<VmInfo> {
  const cfg = load(a.name);
  if (pidOf(a.name)) await qmp(f(a.name, 'qmp.sock'), 'eject', { id: 'cdrom0', force: true });
  cfg.iso = null;
  save(cfg);
  return info(a.name);
}

export async function snapshots(a: { name: string }): Promise<Snapshot[]> {
  load(a.name);
  const { stdout } = await run(QEMU_IMG(), ['info', '-U', '--output=json', f(a.name, 'disk.qcow2')]);
  const j = JSON.parse(stdout);
  return (j.snapshots || []).map((s: any) => ({ name: s.name, date: new Date(s['date-sec'] * 1000).toISOString(), vmStateBytes: s['vm-state-size'] || 0 }));
}
const SNAP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function snapName(s: string) { if (!SNAP_RE.test(s || '')) throw new Error(`bad snapshot name "${s}"`); return s; }
async function snapOp(name: string, live: string, offline: string[], snap: string) {
  load(name); snapName(snap);
  if (pidOf(name)) {
    const out = await hmp(f(name, 'qmp.sock'), `${live} ${snap}`);
    if (/error|not support|failed/i.test(out)) throw new Error(out.trim());
  } else {
    await run(QEMU_IMG(), ['snapshot', ...offline, snap, f(name, 'disk.qcow2')]);
  }
  return snapshots({ name });
}
/** Snapshot the disk; on a running VM this also saves memory, so restore resumes exactly here. */
export const snapshotCreate = (a: { name: string; snapshot: string }) => snapOp(a.name, 'savevm', ['-c'], a.snapshot);
export const snapshotRestore = (a: { name: string; snapshot: string }) => snapOp(a.name, 'loadvm', ['-a'], a.snapshot);
export const snapshotDelete = (a: { name: string; snapshot: string }) => snapOp(a.name, 'delvm', ['-d'], a.snapshot);

export async function clone(a: { name: string; to: string }): Promise<VmInfo> {
  const cfg = load(a.name);
  checkName(a.to);
  if (pidOf(a.name)) throw new Error(`stop "${a.name}" before cloning it`);
  if (fs.existsSync(vmDir(a.to))) throw new Error(`a VM named "${a.to}" already exists`);
  fs.mkdirSync(vmDir(a.to), { recursive: true, mode: 0o700 });
  await run('cp', ['--reflink=auto', f(a.name, 'disk.qcow2'), f(a.to, 'disk.qcow2')]).catch(() => fs.promises.copyFile(f(a.name, 'disk.qcow2'), f(a.to, 'disk.qcow2')));
  if (fs.existsSync(f(a.name, 'vars.qcow2'))) fs.copyFileSync(f(a.name, 'vars.qcow2'), f(a.to, 'vars.qcow2'));
  const forwards: Forward[] = [];
  for (const fw of cfg.forwards) forwards.push({ ...fw, host: await freePort() });
  save({ ...cfg, name: a.to, forwards, createdAt: new Date().toISOString() });
  return info(a.to);
}

/** Grow the disk (stopped VM only). The guest still has to grow its own partition. */
export async function resize(a: { name: string; diskGb: number }): Promise<VmInfo> {
  const cfg = load(a.name);
  if (pidOf(a.name)) throw new Error(`stop "${a.name}" before resizing its disk`);
  if (!(a.diskGb > cfg.diskGb)) throw new Error(`disk can only grow (now ${cfg.diskGb} GB)`);
  await run(QEMU_IMG(), ['resize', f(a.name, 'disk.qcow2'), `${Math.floor(a.diskGb)}G`]);
  cfg.diskGb = Math.floor(a.diskGb);
  save(cfg);
  return info(a.name);
}

/** PNG of the VM's screen right now, base64. */
export async function screenshot(a: { name: string }): Promise<{ mime: 'image/png'; base64: string }> {
  const sock = running(a.name);
  const out = f(a.name, `shot-${process.pid}-${Date.now()}.png`);
  try {
    await qmp(sock, 'screendump', { filename: out, format: 'png' });
    return { mime: 'image/png', base64: fs.readFileSync(out).toString('base64') };
  } finally { fs.rmSync(out, { force: true }); }
}

const SHIFTED: Record<string, string> = { '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '_': 'minus', '+': 'equal', '{': 'bracket_left', '}': 'bracket_right', '|': 'backslash', ':': 'semicolon', '"': 'apostrophe', '<': 'comma', '>': 'dot', '?': 'slash', '~': 'grave_accent' };
const PLAIN: Record<string, string> = { ' ': 'spc', '\n': 'ret', '\t': 'tab', '-': 'minus', '=': 'equal', '[': 'bracket_left', ']': 'bracket_right', '\\': 'backslash', ';': 'semicolon', "'": 'apostrophe', ',': 'comma', '.': 'dot', '/': 'slash', '`': 'grave_accent' };
/** Map one character to the qcodes that type it on a US keyboard. */
export function charKeys(ch: string): string[] {
  if (/^[a-z0-9]$/.test(ch)) return [ch];
  if (/^[A-Z]$/.test(ch)) return ['shift', ch.toLowerCase()];
  if (PLAIN[ch]) return [PLAIN[ch]];
  if (SHIFTED[ch]) return ['shift', SHIFTED[ch]];
  throw new Error(`cannot type character ${JSON.stringify(ch)} (US ASCII only)`);
}
const sendCombo = (sock: string, keys: string[]) => qmp(sock, 'send-key', { keys: keys.map((k) => ({ type: 'qcode', data: k })), 'hold-time': 30 });

/** Type text into the VM as keystrokes (US layout). "\n" is Enter. */
export async function typeText(a: { name: string; text: string }): Promise<{ typed: number }> {
  const sock = running(a.name);
  const combos = [...a.text].map(charKeys);
  for (const c of combos) { await sendCombo(sock, c); await sleep(70); }
  return { typed: combos.length };
}
/** The text on the VM's clipboard (needs qemu-guest-agent and a clipboard tool in the guest). */
export async function clipboardGet(a: { name: string }): Promise<{ text: string }> {
  running(a.name);
  return { text: await qga.clipboardGet(f(a.name, 'qga.sock')) };
}
/** Put text on the VM's clipboard, ready to paste inside it. */
export async function clipboardSet(a: { name: string; text: string }): Promise<{ set: number }> {
  running(a.name);
  await qga.clipboardSet(f(a.name, 'qga.sock'), a.text);
  return { set: [...a.text].length };
}
/** Press key combos, e.g. ["ctrl-alt-delete", "ret", "f2"]. Names are QEMU qcodes joined by "-". */
export async function sendKeys(a: { name: string; keys: string[] }): Promise<{ sent: number }> {
  const sock = running(a.name);
  const alias: Record<string, string> = { enter: 'ret', return: 'ret', escape: 'esc', space: 'spc', del: 'delete', win: 'meta_l', super: 'meta_l', control: 'ctrl' };
  for (const combo of a.keys) {
    await sendCombo(sock, combo.toLowerCase().split('-').filter(Boolean).map((k) => alias[k] || k));
    await sleep(60);
  }
  return { sent: a.keys.length };
}

export function serialTail(a: { name: string; lines?: number }): { text: string } {
  load(a.name);
  try {
    const t = fs.readFileSync(f(a.name, 'serial.log'), 'utf8');
    return { text: t.split('\n').slice(-(a.lines ?? 80)).join('\n') };
  } catch { return { text: '' }; }
}

export function sample(name: string): Sample | null {
  const pid = pidOf(name);
  if (!pid) return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const cpuTicks = Number(rest[11]) + Number(rest[12]);
    const rssBytes = Number(fs.readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4096;
    return { ts: Date.now(), cpuTicks, rssBytes };
  } catch { return null; }
}

export interface StatPoint { ts: number; cpuPct: number; rssMb: number }
/** Keeps a rolling CPU/memory history per VM. Call tick() on an interval. */
export class Sampler {
  private last = new Map<string, Sample>();
  history = new Map<string, StatPoint[]>();
  private keep: number;
  constructor(keep = 120) { this.keep = keep; }
  async tick(names?: string[]) {
    names ??= (await list()).map((v) => v.name);
    for (const n of names) {
      const s = sample(n);
      const prev = this.last.get(n);
      if (!s) { this.last.delete(n); this.history.delete(n); continue; }
      if (prev && s.ts > prev.ts) {
        const cpuPct = Math.max(0, ((s.cpuTicks - prev.cpuTicks) / 100 / ((s.ts - prev.ts) / 1000)) * 100);
        const h = this.history.get(n) ?? [];
        h.push({ ts: s.ts, cpuPct: Math.round(cpuPct * 10) / 10, rssMb: Math.round(s.rssBytes / 1048576) });
        if (h.length > this.keep) h.shift();
        this.history.set(n, h);
      }
      this.last.set(n, s);
    }
  }
}

export async function host(): Promise<{ hostname: string; kvm: boolean; accel: Accel; qemu: string | null; cpus: number; memoryMb: number; freeMemoryMb: number; load: number[]; home: string; vms: number; running: number }> {
  let qemu: string | null = null;
  try { qemu = (await run(QEMU(), ['--version'])).stdout.split('\n')[0]; } catch { /* missing */ }
  const vms = await list();
  return {
    hostname: os.hostname(), kvm: hasKvm(), accel: accel(), qemu, cpus: os.cpus().length,
    memoryMb: Math.round(os.totalmem() / 1048576), freeMemoryMb: Math.round(os.freemem() / 1048576),
    load: os.loadavg().map((n) => Math.round(n * 100) / 100), home: vmsDir(), vms: vms.length, running: vms.filter((v) => v.state !== 'stopped').length,
  };
}

export const vncSocket = (name: string) => { running(name); return f(name, 'vnc.sock'); };
