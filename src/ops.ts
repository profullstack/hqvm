// One vocabulary for every surface: the API's RPC endpoint, the MCP tools, the CLI and the TUI
// all call these operations by name.
import { z } from 'zod';
import * as core from './core.ts';
import * as isos from './isos.ts';
import * as fleet from './fleet.ts';
import * as connect from './connect.ts';

const name = z.string().describe('VM name');
const forward = z.object({ host: z.number().int().min(0).max(65535).describe('host port on 127.0.0.1 (0 = pick a free one)'), guest: z.number().int().min(1).max(65535), proto: z.enum(['tcp', 'udp']).optional() });
const boot = z.enum(['auto', 'disk', 'cdrom']).describe('auto = disk first, then CD (so a fresh VM boots the ISO and an installed one boots its disk)');

export interface Op { description: string; schema: z.ZodObject<any>; write: boolean; run: (args: any) => Promise<unknown> | unknown }
const op = <S extends z.ZodObject<any>>(description: string, schema: S, write: boolean, run: (args: z.infer<S>) => Promise<unknown> | unknown): Op => ({ description, schema, write, run });

export const ops: Record<string, Op> = {
  host: op('Host facts: KVM available, QEMU version, CPUs, memory, VM counts.', z.object({}), false, () => core.host()),
  list: op('List every VM with its state, resources, ISO and port forwards.', z.object({}), false, () => core.list()),
  get: op('One VM in full.', z.object({ name }), false, (a) => core.get(a)),
  create: op('Create a VM. Give an ISO (path, URL, store name or catalog id) to boot an installer or live system.', z.object({
    name, cpus: z.number().int().min(1).optional(), memoryMb: z.number().int().min(128).optional(), diskGb: z.number().int().min(1).optional(),
    iso: z.string().optional().describe('ISO to boot: a file path, an http(s) URL, a name from iso_list or an id from iso_catalog'),
    boot: boot.optional(), firmware: z.enum(['bios', 'uefi']).optional(),
    compat: z.boolean().optional().describe('SATA + e1000 + std VGA for guests without virtio drivers (Windows installers)'),
    forwards: z.array(forward).optional().describe('host->guest port forwards; default forwards a free host port to guest 22'),
    notes: z.string().optional(), start: z.boolean().optional().describe('start it right away'),
  }), true, (a) => core.create(a as core.CreateOpts)),
  start: op('Start a VM.', z.object({ name }), true, (a) => core.start(a)),
  stop: op('Shut a VM down gracefully (ACPI); powers off hard after timeoutSec.', z.object({ name, timeoutSec: z.number().int().min(0).optional(), force: z.boolean().optional() }), true, (a) => core.stop(a)),
  kill: op('Power a VM off immediately.', z.object({ name }), true, (a) => core.kill(a)),
  pause: op('Freeze a running VM.', z.object({ name }), true, (a) => core.pause(a)),
  resume: op('Resume a paused VM.', z.object({ name }), true, (a) => core.resume(a)),
  reset: op('Hard reset (like the reset button).', z.object({ name }), true, (a) => core.reset(a)),
  remove: op('Delete a VM and its disk. Cannot be undone.', z.object({ name, force: z.boolean().optional().describe('also kill it if running') }), true, (a) => core.remove(a)),
  update: op('Change CPUs, memory, boot order, firmware, compat, notes or port forwards (hardware changes apply on next start).', z.object({
    name, cpus: z.number().int().min(1).optional(), memoryMb: z.number().int().min(128).optional(), boot: boot.optional(),
    firmware: z.enum(['bios', 'uefi']).optional(), compat: z.boolean().optional(), notes: z.string().optional(), forwards: z.array(forward).optional(),
  }), true, (a) => core.update(a)),
  iso_attach: op('Put an ISO in the VM\'s CD drive. Works live on a running VM.', z.object({ name, iso: z.string(), boot: boot.optional() }), true, (a) => core.attachIso(a)),
  iso_eject: op('Eject the CD.', z.object({ name }), true, (a) => core.ejectIso(a)),
  iso_list: op('ISOs in the local store.', z.object({}), false, () => isos.isoList()),
  iso_catalog: op('Known installer ISOs that can be used by id.', z.object({}), false, () => isos.CATALOG),
  iso_add: op('Add an ISO to the store from a URL, a catalog id or a local path.', z.object({ src: z.string(), name: z.string().optional() }), true, (a) => isos.isoAdd(a.src, { name: a.name })),
  iso_remove: op('Delete an ISO from the store.', z.object({ name: z.string().describe('ISO file name') }), true, (a) => isos.isoRemove(a.name)),
  snapshots: op('List a VM\'s snapshots.', z.object({ name }), false, (a) => core.snapshots(a)),
  snapshot_create: op('Snapshot a VM. On a running VM memory is saved too.', z.object({ name, snapshot: z.string() }), true, (a) => core.snapshotCreate(a)),
  snapshot_restore: op('Roll a VM back to a snapshot.', z.object({ name, snapshot: z.string() }), true, (a) => core.snapshotRestore(a)),
  snapshot_delete: op('Delete a snapshot.', z.object({ name, snapshot: z.string() }), true, (a) => core.snapshotDelete(a)),
  clone: op('Copy a stopped VM to a new name.', z.object({ name, to: z.string() }), true, (a) => core.clone(a)),
  resize: op('Grow a stopped VM\'s disk.', z.object({ name, diskGb: z.number().int().min(1) }), true, (a) => core.resize(a)),
  screenshot: op('PNG of the VM\'s screen right now.', z.object({ name }), false, (a) => core.screenshot(a)),
  type_text: op('Type text into the VM as keystrokes (US layout; "\\n" is Enter).', z.object({ name, text: z.string() }), true, (a) => core.typeText(a)),
  send_keys: op('Press key combos, e.g. ["ctrl-alt-delete","ret","f2","esc"] (QEMU qcodes joined by "-").', z.object({ name, keys: z.array(z.string()) }), true, (a) => core.sendKeys(a)),
  clipboard_get: op('Read the text on the VM\'s clipboard (the guest needs qemu-guest-agent, plus wl-clipboard or xclip, and a logged-in desktop).', z.object({ name }), false, (a) => core.clipboardGet(a)),
  clipboard_set: op('Put text on the VM\'s clipboard, ready to paste inside it. Any Unicode text, unlike type_text.', z.object({ name, text: z.string().min(1) }), true, (a) => core.clipboardSet(a)),
  serial: op('Tail of the VM\'s serial console log.', z.object({ name, lines: z.number().int().min(1).max(2000).optional() }), false, (a) => core.serialTail(a)),
  connections: op('Connected accounts: CoinPay (who may sign in to this hqvm) and W3BS (whose fleet it manages). Connect with `hqvm connect coinpay|w3bs`.', z.object({}), false, () => connect.connections()),
  disconnect: op('Disconnect an account. For CoinPay the tokens are revoked.', z.object({ provider: z.enum(['coinpay', 'w3bs']) }), true, (a) => connect.disconnect(a)),
  fleet_list: op('Machines in your W3BS Fleet (w3bs.org/fleet): online, and whether they allow running commands.', z.object({}), false, () => fleet.fleetList()),
  fleet_status: op('What one fleet machine has: hqvm version, QEMU, KVM access, VM counts, and what to fix.', z.object({ machine: z.string().describe('fleet machine name or id') }), false, (a) => fleet.fleetStatus(a)),
  fleet_install: op('Install or upgrade hqvm on a fleet machine (npm, as the fleet agent\'s user).', z.object({ machine: z.string() }), true, (a) => fleet.fleetInstall(a)),
  fleet_call: op('Run any hqvm operation on a fleet machine, e.g. op "create" with args {name, iso: "w3bs-os", start: true}, or "list", "screenshot", "type_text".', z.object({ machine: z.string(), op: z.string().describe('operation name, as in this tool list'), args: z.record(z.unknown()).optional() }), true, (a) => fleet.fleetCall(a as any)),
};

export async function call(opName: string, args: unknown): Promise<unknown> {
  const o = ops[opName];
  if (!o) throw new Error(`unknown operation "${opName}"`);
  return o.run(o.schema.parse(args ?? {}));
}
