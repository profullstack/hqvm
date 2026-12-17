import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hqvm-qga-'));
process.env.HQVM_HOME = path.join(tmp, 'data');
process.env.HQVM_CONFIG = path.join(tmp, 'config');
const qga = await import('../src/qga.ts');
const core = await import('../src/core.ts');

/** A guest agent stand-in: the real wire protocol, and guest-exec really runs the program here. */
function fakeAgent(sock: string, opts: { silent?: boolean; stale?: boolean; exec?: (path: string, arg: string[], input: Buffer) => { exitcode: number; out?: string; err?: string } } = {}) {
  const procs = new Map<number, { exited: boolean; exitcode?: number; out: Buffer[]; err: Buffer[] }>();
  let next = 100;
  const server = net.createServer((c) => {
    if (opts.stale) c.write(JSON.stringify({ return: { left: 'over from an earlier client' } }) + '\n');
    let buf = '';
    c.on('data', (d) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (opts.silent) continue;
        const reply = (r: unknown) => c.write(JSON.stringify({ return: r }) + '\n');
        if (msg.execute === 'guest-sync') reply(msg.arguments.id);
        else if (msg.execute === 'guest-exec') {
          const pid = next++;
          const st = { exited: false, exitcode: undefined as number | undefined, out: [] as Buffer[], err: [] as Buffer[] };
          procs.set(pid, st);
          const input = Buffer.from(msg.arguments['input-data'] || '', 'base64');
          if (opts.exec) {
            const r = opts.exec(msg.arguments.path, msg.arguments.arg, input);
            st.exited = true; st.exitcode = r.exitcode; st.out.push(Buffer.from(r.out || '')); st.err.push(Buffer.from(r.err || ''));
          } else {
            const p = spawn(msg.arguments.path, msg.arguments.arg);
            p.stdout.on('data', (b) => st.out.push(b)); p.stderr.on('data', (b) => st.err.push(b));
            p.on('close', (code) => { st.exited = true; st.exitcode = code ?? -1; });
            p.stdin.end(input);
          }
          reply({ pid });
        } else if (msg.execute === 'guest-exec-status') {
          const st = procs.get(msg.arguments.pid)!;
          reply(st.exited ? { exited: true, exitcode: st.exitcode, 'out-data': Buffer.concat(st.out).toString('base64'), 'err-data': Buffer.concat(st.err).toString('base64') } : { exited: false });
        } else c.write(JSON.stringify({ error: { class: 'CommandNotFound', desc: `no ${msg.execute}` } }) + '\n');
      }
    });
  });
  return new Promise<net.Server>((resolve) => server.listen(sock, () => resolve(server)));
}
const sockPath = (n: string) => path.join(tmp, `${n}.sock`);

test('every VM gets a guest agent channel on its own socket', () => {
  const cfg: core.VmConfig = { name: 'a', cpus: 2, memoryMb: 1024, diskGb: 5, iso: null, boot: 'auto', firmware: 'bios', compat: false, forwards: [], notes: '', createdAt: '' };
  const a = core.qemuArgs(cfg, 'kvm');
  assert.ok(a.includes('virtio-serial-pci'));
  assert.ok(a.some((x) => x.startsWith('socket,id=qga0,path=') && x.includes(path.join('a', 'qga.sock')) && x.endsWith('server=on,wait=off')));
  assert.ok(a.includes('virtserialport,chardev=qga0,name=org.qemu.guest_agent.0'));
});

test('guestExec runs a program in the guest with stdin, and returns its exit code and output', async () => {
  const s = sockPath('exec'); const srv = await fakeAgent(s);
  try {
    const r = await qga.guestExec(s, '/bin/sh', ['-c', 'cat; echo oops >&2; exit 7'], 'héllo ✓\nline 2');
    assert.deepEqual(r, { exitcode: 7, stdout: 'héllo ✓\nline 2', stderr: 'oops\n' });
  } finally { srv.close(); }
});

test('replies left on the channel by an earlier client are skipped', async () => {
  const s = sockPath('stale'); const srv = await fakeAgent(s, { stale: true });
  try { assert.equal((await qga.guestExec(s, '/bin/sh', ['-c', 'printf ok'])).stdout, 'ok'); } finally { srv.close(); }
});

test('a guest with no agent is reported in a couple of seconds, with what to install', async () => {
  const s = sockPath('silent'); const srv = await fakeAgent(s, { silent: true });
  try {
    const t = Date.now();
    await assert.rejects(qga.clipboardGet(s), /install "qemu-guest-agent"/);
    assert.ok(Date.now() - t < 5000);
  } finally { srv.close(); }
});

test('a VM started before the channel existed says to restart it', async () => {
  await assert.rejects(qga.clipboardGet(sockPath('missing')), /stop it and start it again/);
});

test('the clipboard script is run with the mode, and the text goes in on stdin', async () => {
  const s = sockPath('clip'); const seen: any[] = [];
  const srv = await fakeAgent(s, { exec: (p, arg, input) => { seen.push({ p, mode: arg[3], script: arg[1], input: input.toString() }); return { exitcode: 0, out: arg[3] === 'get' ? 'from the VM' : '' }; } });
  try {
    assert.equal(await qga.clipboardGet(s), 'from the VM');
    await qga.clipboardSet(s, 'to the VM ✓');
    assert.deepEqual(seen.map((x) => [x.p, x.mode, x.input]), [['/bin/sh', 'get', ''], ['/bin/sh', 'set', 'to the VM ✓']]);
    assert.equal(seen[0].script, qga.CLIP_SCRIPT);
  } finally { srv.close(); }
});

test('no desktop session and no clipboard tool are explained', async () => {
  for (const [code, re] of [[3, /nobody is logged in/], [4, /install "wl-clipboard"/], [1, /failed \(exit 1\): boom/]] as const) {
    const s = sockPath(`fail${code}`); const srv = await fakeAgent(s, { exec: () => ({ exitcode: code, err: 'boom' }) });
    try { await assert.rejects(qga.clipboardGet(s), re); } finally { srv.close(); }
  }
});

test('the clipboard script is valid sh and reports "no session" where there is none', async () => {
  // An empty runtime root: no Wayland socket, no X display.
  const s = sockPath('real'); const srv = await fakeAgent(s);
  const script = qga.CLIP_SCRIPT.replace('/run/user/*', `${tmp}/nouser/*`).replace('/tmp/.X11-unix/X*', `${tmp}/nox/X*`);
  try { assert.equal((await qga.guestExec(s, '/bin/sh', ['-c', script, 'hqvm-clip', 'get'])).exitcode, 3); } finally { srv.close(); }
});
