import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createTestApp, renderToScreen, renderToText } from '@profullstack/hqtui';
import type { Client } from '../src/client.ts';
import { createController, view } from '../src/tui.ts';
import { decodePng } from '../src/tui-png.ts';
import { disabledReason, serialLines } from '../src/tui-view.ts';

const vm = (name: string, state: string, extra: Record<string, unknown> = {}) => ({
  name, state, cpus: 2, memoryMb: 512, diskGb: 2, diskBytes: 200704, iso: '/isos/alpine-virt-3.21.0-x86_64.iso', boot: 'auto',
  firmware: 'bios', compat: false, forwards: [{ host: 45387, guest: 22, proto: 'tcp' }], notes: 'smoke test box',
  createdAt: '2026-12-15T00:00:00.000Z', pid: state === 'stopped' ? null : 4242, accel: 'kvm',
  startedAt: state === 'stopped' ? null : new Date(Date.now() - 90_000).toISOString(), ...extra,
});

/** A client over an in-memory fleet that records every op it is asked to run. */
function fakeClient(opts: { fail?: Record<string, string>; hold?: string[] } = {}) {
  const calls: { op: string; args: any }[] = [];
  const vms: any[] = [vm('smoke', 'running'), vm('builder', 'stopped', { iso: null, forwards: [], notes: '' }), vm('win11', 'paused', { memoryMb: 8192 })];
  const held: (() => void)[] = [];
  const client: Client = {
    where: 'local',
    async call(op: string, args: any = {}) {
      calls.push({ op, args });
      if (opts.hold?.includes(op)) await new Promise<void>((r) => held.push(r));
      if (opts.fail?.[op]) throw new Error(opts.fail[op]);
      const at = vms.findIndex((v) => v.name === args.name);
      switch (op) {
        case 'list': return vms.map((v) => ({ ...v })) as any;
        case 'snapshots': return (args.name === 'smoke' ? [{ name: 'fresh-install', date: '2026-12-14T10:30:00.000Z', vmStateBytes: 0 }] : []) as any;
        case 'serial': return { text: args.name === 'smoke' ? 'Welcome to Alpine Linux 3.21\r\n\x1b[1mlocalhost login:\x1b[0m ' : '' } as any;
        case 'iso_list': return [{ name: 'alpine-virt-3.21.0-x86_64.iso', path: '/isos/a.iso', bytes: 66 * 1048576, status: 'ready' }] as any;
        case 'iso_catalog': return [{ id: 'netboot-xyz', title: 'netboot.xyz', url: 'https://boot.netboot.xyz/ipxe/netboot.xyz.iso' }] as any;
        case 'start': vms[at].state = 'running'; return vms[at];
        case 'stop': case 'kill': vms[at].state = 'stopped'; return vms[at];
        case 'pause': vms[at].state = 'paused'; return vms[at];
        case 'resume': vms[at].state = 'running'; return vms[at];
        case 'remove': vms.splice(at, 1); return { removed: args.name } as any;
        case 'create': vms.push(vm(args.name, args.start ? 'running' : 'stopped', { cpus: args.cpus, memoryMb: args.memoryMb, diskGb: args.diskGb })); return vms[vms.length - 1];
        default: return {} as any;
      }
    },
    async stats() {
      return {
        host: { hostname: 'testbox', kvm: true, qemu: 'QEMU emulator version 9.2.1', cpus: 8, memoryMb: 32000, freeMemoryMb: 12345, load: [0.5, 0.4, 0.3], vms: vms.length, running: vms.filter((v) => v.state !== 'stopped').length },
        history: { smoke: Array.from({ length: 30 }, (_, i) => ({ ts: i, cpuPct: 10 + i, rssMb: 100 + i })) },
      };
    },
  };
  return { client, calls, vms, release: () => held.splice(0).forEach((r) => r()) };
}

async function boot(opts: Parameters<typeof fakeClient>[0] = {}, size = { width: 140, height: 40 }) {
  const fake = fakeClient(opts);
  let quit = false;
  const c = createController(fake.client, { invalidate: () => {}, quit: () => { quit = true; } });
  const app = createTestApp(({ ui }) => view(ui, c.state, c.handlers), { ...size, quitKeys: [], focusNavigation: false });
  app.app.on('key', (e) => c.key(e));
  app.app.on('paste', (e) => c.paste(e.text));
  await c.refresh();
  app.redraw();
  const settle = async () => { await c.idle(); await new Promise((r) => setImmediate(r)); app.redraw(); };
  return { ...fake, c, app, settle, quit: () => quit, ops: () => fake.calls.filter((x) => !['list', 'snapshots', 'serial'].includes(x.op)) };
}

test('main screen shows the host, every VM and its state', async () => {
  const { c } = await boot();
  for (const size of [{ width: 140, height: 40 }, { width: 80, height: 24 }]) {
    const text = renderToText(({ ui }) => view(ui, c.state, c.handlers), size);
    for (const want of ['hqvm', 'testbox', 'KVM yes', '9.2.1', '2 running of 3', 'smoke', 'builder', 'win11', 'running', 'stopped', 'paused']) {
      assert.ok(text.includes(want), `${size.width}x${size.height} is missing "${want}"\n${text}`);
    }
    assert.equal(text.split('\n').length <= size.height, true);
  }
});

test('detail panel: config, forwards, notes, snapshots, live numbers, serial tail', async () => {
  const { app } = await boot();
  const text = app.screen();
  for (const want of ['127.0.0.1:45387 -> 22', 'smoke test box', 'fresh-install', 'alpine-virt-3.21.0-x86_64.iso', '39.0%', '129M', 'Welcome to Alpine Linux 3.21', 'localhost login:', 'Serial console']) {
    assert.ok(text.includes(want), `missing "${want}"\n${text}`);
  }
  assert.ok(!text.includes('\x1b'), 'escape sequences from the serial log must not reach the screen');
});

test('state is colored and the selected VM drives the detail panel', async () => {
  const { c, app } = await boot();
  const screen = renderToScreen(({ ui, theme }) => { view(ui, c.state, c.handlers); assert.ok(theme); }, { width: 140, height: 40 });
  const run = screen.find('running')!, stop = screen.find('stopped')!;
  assert.notDeepEqual(screen.cell(run.x, run.y).fg, screen.cell(stop.x, stop.y).fg);
  app.press('down');
  assert.equal(c.state.selected, 'builder');
  app.press('j');
  assert.equal(c.state.selected, 'win11');
  app.press('k', 'up', 'up');
  assert.equal(c.state.selected, 'smoke');
});

test('mouse: a click selects a row, hover highlights it, a bar button runs its action', async () => {
  const t = await boot();
  const at = t.app.find('builder')!;
  t.app.hover(at.x, at.y);
  assert.equal(t.c.state.hovered, 1);
  t.app.click(at.x, at.y);
  assert.equal(t.c.state.selected, 'builder');
  t.app.clickText('Start');
  await t.settle();
  assert.deepEqual(t.ops().map((x) => [x.op, x.args.name]), [['start', 'builder']]);
  assert.equal(t.vms[1].state, 'running');
  assert.ok(t.app.contains('started builder'));
  t.app.clickText('Help');
  assert.ok(t.app.contains('power off immediately'));
  t.app.clickText('Close');
  assert.equal(t.c.state.modal, null);
});

test('keys run ops on the selected VM; p toggles pause and resume', async () => {
  const t = await boot();
  t.app.press('p');
  await t.settle();
  assert.equal(t.vms[0].state, 'paused');
  assert.ok(t.app.contains('Resume'));
  t.app.press('p');
  await t.settle();
  t.app.press('x');
  await t.settle();
  t.app.press('K');
  await t.settle();
  assert.deepEqual(t.ops().map((x) => x.op), ['pause', 'resume', 'stop']);
  assert.ok(t.app.contains('smoke is not running'), 'K on a stopped VM explains itself instead of calling the op');
});

test('an op that fails becomes a toast, and the app keeps running', async () => {
  const t = await boot({ fail: { reset: 'QMP socket closed' } });
  t.app.press('r');
  await t.settle();
  assert.ok(t.app.contains('Resetting smoke failed: QMP socket closed'), t.app.screen());
  assert.equal(t.c.state.toast?.kind, 'error');
  t.app.press('down');
  assert.equal(t.c.state.selected, 'builder');
});

test('a long op shows a spinner and does not block input', async () => {
  const t = await boot({ hold: ['stop'] });
  t.app.press('x');
  t.app.redraw();
  assert.ok(t.app.contains('Stopping smoke'));
  assert.equal(t.c.state.jobs.length, 1);
  t.app.press('down');
  assert.equal(t.c.state.selected, 'builder', 'selection still moves while stop is in flight');
  t.release();
  await t.settle();
  assert.equal(t.c.state.jobs.length, 0);
  assert.ok(t.app.contains('stopped smoke'));
});

test('delete asks first: Cancel is the default, y confirms', async () => {
  const t = await boot();
  t.app.press('d');
  assert.ok(t.app.contains('Delete smoke?'));
  assert.ok(t.app.contains('cannot be undone'), t.app.screen());
  t.app.press('enter');
  await t.settle();
  assert.equal(t.ops().length, 0, 'Enter on the default button cancels');
  t.app.press('d', 'y');
  await t.settle();
  assert.deepEqual(t.ops().map((x) => [x.op, x.args]), [['remove', { name: 'smoke', force: true }]]);
  assert.ok(!t.vms.some((v) => v.name === 'smoke'));
  assert.equal(t.c.state.selected, 'builder');
});

test('new VM form: name, ISO picker with store + catalog + none, numbers, toggles', async () => {
  const t = await boot();
  t.app.press('n');
  await t.settle();
  for (const want of ['New VM', 'none', 'alpine-virt-3.21.0-x86_64.iso', 'netboot.xyz', 'UEFI firmware', 'Start now', 'Create']) assert.ok(t.app.contains(want), `missing "${want}"\n${t.app.screen()}`);
  t.app.press('enter');
  assert.ok(t.app.contains('Name:'), 'an empty name is refused in the form');
  t.app.type('quiet');                 // "q" is text here, not quit
  assert.equal(t.quit(), false);
  t.app.press('tab', 'down');          // ISO list: none -> alpine
  t.app.press('tab');
  t.app.press('backspace'); t.app.type('4x');   // cpus: digits only
  t.app.press('tab');
  t.app.press('ctrl+u'); t.app.type('1024');
  t.app.press('tab');
  t.app.press('ctrl+u'); t.app.type('5');
  t.app.press('tab', 'space');         // UEFI on
  t.app.clickText('Start now');        // start off, by mouse
  t.app.press('enter');
  await t.settle();
  assert.deepEqual(t.ops().filter((x) => x.op === 'create').map((x) => x.args), [{
    name: 'quiet', cpus: 4, memoryMb: 1024, diskGb: 5, iso: 'alpine-virt-3.21.0-x86_64.iso', firmware: 'uefi', compat: false, start: false,
  }]);
  assert.equal(t.c.state.modal, null);
  assert.equal(t.c.state.selected, 'quiet');
  assert.ok(t.app.contains('created quiet'));
});

test('attach ISO, eject, snapshot, restore, clone and type text', async () => {
  const t = await boot();
  t.app.press('i');
  await t.settle();
  t.app.clickText('netboot.xyz');      // one click picks
  await t.settle();
  t.app.press('e');
  await t.settle();
  t.app.press('S');
  t.app.press('ctrl+u'); t.app.type('before-upgrade');
  t.app.press('enter');
  await t.settle();
  t.app.press('R');
  await t.settle();
  assert.ok(t.app.contains('fresh-install'));
  t.app.press('enter');
  await t.settle();
  t.app.press('t');
  t.app.type('root\\n');
  t.app.press('enter');
  await t.settle();
  t.app.press('down', 'c');            // builder is stopped, so it can be cloned
  t.app.press('ctrl+u'); t.app.type('builder2');
  t.app.clickText('OK');
  await t.settle();
  assert.deepEqual(t.ops().filter((x) => !x.op.startsWith('iso_l') && x.op !== 'iso_catalog').map((x) => [x.op, x.args]), [
    ['iso_attach', { name: 'smoke', iso: 'netboot-xyz' }],
    ['iso_eject', { name: 'smoke' }],
    ['snapshot_create', { name: 'smoke', snapshot: 'before-upgrade' }],
    ['snapshot_restore', { name: 'smoke', snapshot: 'fresh-install' }],
    ['type_text', { name: 'smoke', text: 'root\n' }],
    ['clone', { name: 'builder', to: 'builder2' }],
  ]);
});

test('help opens with ?, Escape closes a modal, q and Ctrl+C quit', async () => {
  const t = await boot();
  t.app.press('?');
  assert.ok(t.app.contains('roll back to a snapshot'));
  t.app.press('escape');
  assert.equal(t.c.state.modal, null);
  t.app.press('S', 'escape');
  assert.equal(t.c.state.modal, null);
  assert.equal(t.quit(), false);
  t.app.press('q');
  assert.equal(t.quit(), true);
  const u = await boot();
  u.app.press('ctrl+c');
  assert.equal(u.quit(), true);
});

test('a refresh that fails is shown and the last good data stays', async () => {
  const t = await boot();
  t.client.stats = async () => { throw new Error('ECONNREFUSED'); };
  await t.c.refresh();
  t.app.redraw();
  assert.ok(t.app.contains('refresh failed: ECONNREFUSED'));
  assert.ok(t.app.contains('smoke'));
});

test('view screen: the screenshot PNG is decoded and drawn', async () => {
  const t = await boot();
  const png = makePng(4, 2, [255, 0, 0]);
  const call = t.client.call;
  t.client.call = (async (op: string, args: any) => (op === 'screenshot' ? { mime: 'image/png', base64: png.toString('base64') } : call(op, args))) as any;
  t.app.press('v');
  await new Promise((r) => setImmediate(r));
  t.app.redraw();
  const m = t.c.state.modal;
  assert.ok(m && m.kind === 'screen' && m.image, 'the modal holds a decoded image');
  assert.equal(m.image.width, 4);
  assert.ok(t.app.contains('smoke screen'));
  assert.ok(t.app.contains('4×2'));
});

test('decodePng reads RGB, RGBA, grey and palette images through every filter', () => {
  const rgb = decodePng(makePng(3, 3, [10, 20, 30]));
  assert.deepEqual([rgb.width, rgb.height, ...rgb.data.slice(0, 4)], [3, 3, 10, 20, 30, 255]);
  assert.deepEqual([...rgb.data.slice(32, 36)], [10, 20, 30, 255]);
  // Sub-filtered RGBA row: deltas that add up to (5,6,7,8) then (10,12,14,16).
  const rgba = decodePng(pngOf(2, 1, 8, 6, Buffer.from([1, 5, 6, 7, 8, 5, 6, 7, 8])));
  assert.deepEqual([...rgba.data], [5, 6, 7, 8, 10, 12, 14, 16]);
  // 1-bit palette, Up filter on the second row.
  const pal = decodePng(pngOf(2, 2, 1, 3, Buffer.from([0, 0b01000000, 2, 0b10000000]), Buffer.from([0, 0, 0, 255, 255, 255])));
  assert.deepEqual([...pal.data].filter((_, i) => i % 4 === 0), [0, 255, 255, 255]);
  const grey = decodePng(pngOf(1, 1, 8, 0, Buffer.from([0, 77])));
  assert.deepEqual([...grey.data], [77, 77, 77, 255]);
  assert.throws(() => decodePng(Buffer.from('nope')), /not a PNG/);
});

test('helpers', () => {
  assert.deepEqual(serialLines('boot\r\n\x1b[32mok\x1b[0m\r\nprogress 1\rprogress 2\n\n'), ['boot', 'ok', 'progress 2']);
  assert.equal(disabledReason('s', vm('a', 'running') as any), 'a is already running');
  assert.equal(disabledReason('c', vm('a', 'stopped') as any), '');
  assert.equal(disabledReason('n', null), '');
});

function chunk(kind: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(kind, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}
function pngOf(width: number, height: number, depth: number, type: number, raw: Buffer, palette?: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = depth; ihdr[9] = type;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...(palette ? [chunk('PLTE', palette)] : []),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
/** A solid 8-bit RGB image, unfiltered rows. */
function makePng(width: number, height: number, rgb: number[]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  return pngOf(width, height, 8, 2, Buffer.concat(Array.from({ length: height }, () => row)));
}
