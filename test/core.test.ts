import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hqvm-test-'));
process.env.HQVM_HOME = path.join(tmp, 'data');
process.env.HQVM_CONFIG = path.join(tmp, 'config');
const core = await import('../src/core.ts');
const { parseMb, parseGb, parseForward } = await import('../src/parse.ts');
const { ops, call } = await import('../src/ops.ts');
const isos = await import('../src/isos.ts');

const cfg = (over: Partial<core.VmConfig> = {}): core.VmConfig => ({ name: 'a', cpus: 2, memoryMb: 1024, diskGb: 5, iso: null, boot: 'auto', firmware: 'bios', compat: false, forwards: [{ host: 2222, guest: 22, proto: 'tcp' }], notes: '', createdAt: '', ...over });
const bootindex = (args: string[], dev: string) => { const d = args.find((x) => x.startsWith(dev)); return d && /bootindex=(\d)/.exec(d)?.[1]; };

test('auto boot tries the disk first, then the CD, so a fresh VM falls through to the ISO', () => {
  const a = core.qemuArgs(cfg({ iso: '/x/y.iso' }), 'kvm');
  assert.equal(bootindex(a, 'virtio-blk-pci'), '1');
  assert.equal(bootindex(a, 'ide-cd'), '2');
  assert.ok(a.some((x) => x.includes('media=cdrom') && x.includes('file=/x/y.iso')));
});
test('cdrom boot puts the CD first; disk boot leaves the CD out of the boot order', () => {
  const cd = core.qemuArgs(cfg({ boot: 'cdrom', iso: '/x.iso' }), 'kvm');
  assert.equal(bootindex(cd, 'ide-cd'), '1');
  assert.equal(bootindex(cd, 'virtio-blk-pci'), '2');
  assert.equal(bootindex(core.qemuArgs(cfg({ boot: 'disk' }), 'kvm'), 'ide-cd'), undefined);
});
test('an empty CD drive is always present so an ISO can be attached live', () => {
  const a = core.qemuArgs(cfg(), 'kvm');
  assert.ok(a.some((x) => x.startsWith('ide-cd,drive=cd0,id=cdrom0')));
  assert.ok(a.some((x) => x.includes('media=cdrom') && !x.includes('file=')));
});
test('on q35 the CD is pinned to ide.1 (its own AHCI port) so disk+CD do not collide', () => {
  const a = core.qemuArgs(cfg({ iso: '/x.iso' }), 'kvm');
  assert.ok(a.some((x) => x.startsWith('ide-cd,drive=cd0,id=cdrom0') && x.includes('bus=ide.1')));
});
test('compat swaps virtio for SATA, e1000 and std VGA', () => {
  const a = core.qemuArgs(cfg({ compat: true }), 'tcg');
  assert.ok(a.some((x) => x.startsWith('ide-hd')) && a.includes('VGA') && a.some((x) => x.startsWith('e1000')));
  assert.ok(a.includes('q35,accel=tcg') && a[a.indexOf('-cpu') + 1] === 'max');
});
test('forwards bind to loopback only', () => {
  const a = core.qemuArgs(cfg({ forwards: [{ host: 8080, guest: 80 }, { host: 5353, guest: 53, proto: 'udp' }] }), 'kvm');
  assert.ok(a.includes('user,id=n0,hostfwd=tcp:127.0.0.1:8080-:80,hostfwd=udp:127.0.0.1:5353-:53'));
});
test('charKeys maps US ASCII, shift included', () => {
  assert.deepEqual(core.charKeys('a'), ['a']);
  assert.deepEqual(core.charKeys('A'), ['shift', 'a']);
  assert.deepEqual(core.charKeys('\n'), ['ret']);
  assert.deepEqual(core.charKeys('!'), ['shift', '1']);
  assert.deepEqual(core.charKeys('_'), ['shift', 'minus']);
  assert.deepEqual(core.charKeys('/'), ['slash']);
  assert.throws(() => core.charKeys('é'));
});
test('parsers', () => {
  assert.equal(parseMb('2G'), 2048); assert.equal(parseMb('512M'), 512); assert.equal(parseMb('1.5g'), 1536); assert.equal(parseMb('768'), 768);
  assert.throws(() => parseMb('lots'));
  assert.equal(parseGb('20G'), 20); assert.throws(() => parseGb('0'));
  assert.deepEqual(parseForward('8080:80'), { host: 8080, guest: 80, proto: 'tcp' });
  assert.deepEqual(parseForward('22'), { host: 0, guest: 22, proto: 'tcp' });
  assert.deepEqual(parseForward('53:53/udp'), { host: 53, guest: 53, proto: 'udp' });
  assert.throws(() => parseForward('a:b'));
});
test('names are validated before anything touches the disk', async () => {
  await assert.rejects(call('create', { name: '../evil' }), /bad VM name/);
  await assert.rejects(call('get', { name: 'nope' }), /no VM named/);
  await assert.rejects(call('nope', {}), /unknown operation/);
  await assert.rejects(call('create', { name: 'x', cpus: 0 }));
});
test('every op has a description and an object schema', () => {
  for (const [n, o] of Object.entries(ops)) { assert.ok(o.description.length > 5, n); assert.ok(o.schema.shape, n); }
});
test('iso store: add from a path, list, resolve by name, remove; traversal is refused', async () => {
  const src = path.join(tmp, 'My Distro.iso');
  fs.writeFileSync(src, 'not really an iso');
  const added = await isos.isoAdd(src);
  assert.equal(added.name, 'My_Distro.iso');
  assert.deepEqual(isos.isoList().map((i) => i.name), ['My_Distro.iso']);
  assert.equal(await isos.resolveIso('My_Distro.iso'), added.path);
  await assert.rejects(isos.resolveIso('missing.iso'), /ISO not found/);
  assert.throws(() => isos.isoRemove('../../etc/passwd'), /ISO not found/);
  isos.isoRemove('My_Distro.iso');
  assert.equal(isos.isoList().length, 0);
});
test('create/update/clone/resize/snapshot/remove on a stopped VM (needs qemu-img)', async (t) => {
  try { (await import('node:child_process')).execFileSync('qemu-img', ['--version']); } catch { return t.skip('qemu-img not installed'); }
  const vm: any = await call('create', { name: 'unit', memoryMb: 256, diskGb: 1, forwards: [{ host: 0, guest: 22 }] });
  assert.equal(vm.state, 'stopped'); assert.ok(vm.forwards[0].host > 0);
  await assert.rejects(call('create', { name: 'unit' }), /already exists/);
  assert.equal(((await call('update', { name: 'unit', cpus: 1, boot: 'cdrom', notes: 'hi' })) as any).boot, 'cdrom');
  assert.deepEqual(((await call('snapshot_create', { name: 'unit', snapshot: 'clean' })) as any[]).map((s) => s.name), ['clean']);
  assert.equal(((await call('snapshot_delete', { name: 'unit', snapshot: 'clean' })) as any[]).length, 0);
  assert.equal(((await call('resize', { name: 'unit', diskGb: 2 })) as any).diskGb, 2);
  await assert.rejects(call('resize', { name: 'unit', diskGb: 1 }), /only grow/);
  const c: any = await call('clone', { name: 'unit', to: 'unit2' });
  assert.notEqual(c.forwards[0].host, vm.forwards[0].host);
  await assert.rejects(call('screenshot', { name: 'unit' }), /not running/);
  await call('remove', { name: 'unit' }); await call('remove', { name: 'unit2' });
  assert.equal(((await call('list', {})) as any[]).length, 0);
});
test('a URL download reports bytes as they land and shows up in the ISO list with its total', async () => {
  const http = await import('node:http');
  const chunk = Buffer.alloc(64 * 1024, 1);
  let release = () => {};
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-length': String(chunk.length * 4) });
    res.write(chunk); res.write(chunk);
    release = () => { res.write(chunk); res.end(chunk); };
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const seen: { name: string; got: number; total: number }[] = [];
  let mid: any;
  const off = isos.onIsoProgress((p) => {
    seen.push(p);
    if (!mid && p.got > 0) { mid = isos.isoList().find((i) => i.name === 'big.iso'); release(); }
  });
  try {
    const added = await isos.isoAdd(`http://127.0.0.1:${(srv.address() as any).port}/big.iso`);
    assert.equal(added.bytes, chunk.length * 4);
    assert.equal(mid.status, 'downloading');
    assert.equal(mid.total, chunk.length * 4);
    assert.ok(mid.bytes > 0 && mid.bytes < mid.total);
    assert.deepEqual(seen.at(-1), { name: 'big.iso', got: chunk.length * 4, total: chunk.length * 4 });
    assert.ok(seen.every((p, i) => i === 0 || p.got >= seen[i - 1].got));
  } finally { off(); srv.close(); isos.isoRemove('big.iso'); }
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
