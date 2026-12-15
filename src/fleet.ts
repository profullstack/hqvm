// W3BS Fleet (w3bs.org/fleet): run hqvm on any machine in your fleet through the `w3bs` CLI.
// Nothing listens on the machine: the fleet agent polls outbound, so this works behind NAT.
import { execFile } from 'node:child_process';

const W3BS = () => process.env.HQVM_W3BS || 'w3bs';
// The fleet agent runs under systemd with a bare PATH: add the places node and npm globals live.
const PATH_PREFIX = 'export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$HOME/.volta/bin:$HOME/.nvm/current/bin:/usr/local/bin:$PATH"; ';

export interface FleetMachine { id: string; name: string; hostname: string; online: boolean; canRun: boolean; lastSeen: string | null; os: string | null }
export interface FleetStatus { machine: string; hqvm: string | null; qemu: string | null; kvm: boolean; node: string | null; vms: number | null; running: number | null; hint: string | null }

function w3bs(args: string[], timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(W3BS(), args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && (err as any).code === 'ENOENT') return reject(new Error('the w3bs CLI is not installed: curl -fsSL https://w3bs.org/install.sh | sh, then w3bs login'));
      let j: any;
      try { j = JSON.parse(stdout); } catch { return reject(new Error((stderr || stdout || err?.message || 'w3bs failed').trim().split('\n').slice(-2).join(' '))); }
      if (j.result !== 'ok') return reject(new Error(j.error?.message || j.message || `w3bs ${args[1]} failed: ${JSON.stringify(j).slice(0, 200)}`));
      resolve(j.data);
    });
  });
}

export async function fleetList(): Promise<FleetMachine[]> {
  const d = await w3bs(['fleet', 'ls', '--json'], 30000);
  return (d.machines || []).map((m: any) => ({
    id: m.id, name: m.name, hostname: m.hostname, online: !!m.online,
    canRun: !!m.permissions?.['terminal.exec'], lastSeen: m.last_seen_at || null,
    os: m.info?.os?.pretty || m.info?.os_pretty || m.info?.os?.name || m.info?.platform || null,
  }));
}

/** Run a shell command on one fleet machine and return its stdout. */
export async function fleetExec(machine: string, command: string, timeoutSec = 120): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (!/^[A-Za-z0-9._-]+$/.test(machine || '')) throw new Error(`bad machine name "${machine}"`);
  // w3bs.org allows 10 runs a minute per account: wait it out instead of failing the command.
  let d: any;
  for (let attempt = 0; ; attempt++) {
    try { d = await w3bs(['fleet', 'run', '--json', '--timeout', String(Math.min(600, Math.max(1, timeoutSec))), '--on', machine, PATH_PREFIX + command], (timeoutSec + 30) * 1000); break; }
    catch (e: any) { if (attempt >= 4 || !/runs a minute|rate limit|too many/i.test(e.message || '')) throw e; await new Promise((r) => setTimeout(r, 15000)); }
  }
  const r = d.run?.results?.[0];
  if (!r) throw new Error(`"${machine}" did not run the command: it is not in your fleet, is offline, or has not granted "Run commands" (on the machine: w3bs fleet allow-exec on; then grant Run commands at w3bs.org/fleet)`);
  if (r.status !== 'done' && r.exit_code == null) throw new Error(`${machine}: ${r.reason || r.status}`);
  return { stdout: r.stdout || '', stderr: r.stderr || '', exitCode: r.exit_code ?? 1 };
}

/** What a machine has: hqvm, QEMU, KVM access, and its VM counts. */
export async function fleetStatus(a: { machine: string }): Promise<FleetStatus> {
  const probe = 'echo "node=$(command -v node >/dev/null && node -v)"; echo "qemu=$(command -v qemu-system-x86_64 >/dev/null && qemu-system-x86_64 --version | head -1)"; echo "kvm=$([ -w /dev/kvm ] && echo yes || echo no)"; echo "hqvm=$(command -v hqvm >/dev/null && hqvm --version)"; command -v hqvm >/dev/null && echo "host=$(hqvm --local --json host | tr -d "\\n")"; true';
  const { stdout } = await fleetExec(a.machine, probe, 60);
  const kv: Record<string, string> = {};
  for (const line of stdout.split('\n')) { const i = line.indexOf('='); if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim(); }
  let host: any = null;
  try { host = kv.host ? JSON.parse(kv.host) : null; } catch { /* old hqvm */ }
  const hint = !kv.node ? 'Node.js 20+ is missing: install it first' : !kv.hqvm ? `hqvm is not installed: hqvm fleet install ${a.machine}` : !kv.qemu ? 'QEMU is missing: sudo apt install qemu-system-x86 qemu-utils ovmf' : kv.kvm !== 'yes' ? 'no KVM access (VMs will be slow): sudo usermod -aG kvm <agent user>, or the host has no virtualization' : null;
  return { machine: a.machine, hqvm: kv.hqvm || null, qemu: kv.qemu || null, kvm: kv.kvm === 'yes', node: kv.node || null, vms: host?.vms ?? null, running: host?.running ?? null, hint };
}

/** Install or upgrade hqvm on a fleet machine (npm, as the agent's user; no root). */
export async function fleetInstall(a: { machine: string }): Promise<FleetStatus & { log: string }> {
  const cmd = 'command -v npm >/dev/null || { echo "npm not found: install Node.js 20+ on this machine first" >&2; exit 3; }; (npm install -g @profullstack/hqvm@latest >/dev/null 2>&1 || npm install -g --prefix "$HOME/.local" @profullstack/hqvm@latest 2>&1 | tail -3) && hqvm --version';
  const r = await fleetExec(a.machine, cmd, 300);
  if (r.exitCode !== 0) throw new Error(`install on ${a.machine} failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return { ...(await fleetStatus(a)), log: r.stdout.trim() };
}

/** Call any hqvm operation on a fleet machine. */
export async function fleetCall(a: { machine: string; op: string; args?: Record<string, unknown> }): Promise<unknown> {
  if (!/^[a-z_]+$/.test(a.op)) throw new Error(`bad operation "${a.op}"`);
  if (a.op.startsWith('fleet_')) throw new Error('fleet operations run from your own machine, not through another fleet machine');
  const b64 = Buffer.from(JSON.stringify(a.args ?? {})).toString('base64');
  const slow = ['create', 'iso_add', 'iso_attach', 'stop', 'clone', 'snapshot_create', 'snapshot_restore'].includes(a.op);
  const r = await fleetExec(a.machine, `command -v hqvm >/dev/null || { echo '{"error":"hqvm is not installed on this machine: hqvm fleet install ${a.machine}"}'; exit 0; }; hqvm --local call ${a.op} --b64 ${b64}`, slow ? 600 : 90);
  const line = r.stdout.trim().split('\n').pop() || '';
  let j: any;
  try { j = JSON.parse(line); } catch { throw new Error(`${a.machine}: ${(r.stderr || r.stdout || 'no output').trim().split('\n').slice(-2).join(' ')}`); }
  if (j && j.error) throw new Error(`${a.machine}: ${j.error}`);
  return j.result;
}
