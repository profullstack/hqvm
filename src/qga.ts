// QEMU guest agent client (qemu-ga in the guest, a virtio-serial port on the host side) and the
// clipboard built on it. One short-lived connection per call: the port takes one client at a time.
import fs from 'node:fs';
import net from 'node:net';

export class QgaError extends Error {}

const NO_AGENT = 'the guest agent is not answering: install "qemu-guest-agent" in the VM (W3BS OS 1.2.10 and later ship it) and make sure it is running';

/** Run guest agent commands over one connection. The agent has no greeting, so sync first: a reply to guest-sync proves it is there and skips anything left over from an earlier client. */
function session<T>(sock: string, fn: (cmd: <R>(execute: string, args?: Record<string, unknown>) => Promise<R>) => Promise<T>, timeoutMs = 15000): Promise<T> {
  if (!fs.existsSync(sock)) return Promise.reject(new QgaError('this VM was started without a guest agent channel: stop it and start it again'));
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock);
    let buf = '';
    let waiting: { resolve: (v: any) => void; reject: (e: Error) => void; match?: (r: unknown) => boolean } | null = null;
    let finished = false;
    const finish = (err: Error | null, val?: T) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); clearTimeout(syncTimer);
      c.destroy();
      if (err) reject(err); else resolve(val as T);
    };
    const timer = setTimeout(() => finish(new QgaError('the guest agent took too long to answer')), timeoutMs);
    // No agent in the guest means silence, not an error: give up on the sync quickly.
    const syncTimer = setTimeout(() => finish(new QgaError(NO_AGENT)), 2500);
    const cmd = <R>(execute: string, args?: Record<string, unknown>, match?: (r: unknown) => boolean) => new Promise<R>((res, rej) => {
      waiting = { resolve: res, reject: rej, match };
      c.write(JSON.stringify(args ? { execute, arguments: args } : { execute }) + '\n');
    });
    c.on('error', (e) => finish(new QgaError(`guest agent connect failed: ${e.message}`)));
    c.on('close', () => finish(new QgaError('the guest agent channel closed (is another client using it?)')));
    c.on('data', (d) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/^\xff+/, '').trim();
        buf = buf.slice(i + 1);
        if (!line || !waiting) continue;
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; }
        const w = waiting;
        if (msg.error) { if (w.match) continue; waiting = null; w.reject(new QgaError(msg.error.desc || 'guest agent error')); continue; }
        if (!('return' in msg) || (w.match && !w.match(msg.return))) continue;
        waiting = null;
        w.resolve(msg.return);
      }
    });
    c.on('connect', async () => {
      try {
        const id = Math.floor(Math.random() * 2 ** 31);
        await cmd('guest-sync', { id }, (r) => r === id);
        clearTimeout(syncTimer);
        finish(null, await fn((execute, args) => cmd(execute, args)));
      } catch (e) { finish(e as Error); }
    });
  });
}

export interface ExecResult { exitcode: number; stdout: string; stderr: string }

/** Run a program in the guest (as the agent's user, normally root) and wait for it. */
export function guestExec(sock: string, path: string, arg: string[], input?: string, timeoutMs = 15000): Promise<ExecResult> {
  return session(sock, async (cmd) => {
    const { pid } = await cmd<{ pid: number }>('guest-exec', {
      path, arg, 'capture-output': true,
      ...(input === undefined ? {} : { 'input-data': Buffer.from(input, 'utf8').toString('base64') }),
    });
    for (;;) {
      const s = await cmd<{ exited: boolean; exitcode?: number; 'out-data'?: string; 'err-data'?: string }>('guest-exec-status', { pid });
      if (s.exited) {
        const dec = (b?: string) => (b ? Buffer.from(b, 'base64').toString('utf8') : '');
        return { exitcode: s.exitcode ?? -1, stdout: dec(s['out-data']), stderr: dec(s['err-data']) };
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }, timeoutMs);
}

// The clipboard belongs to the user's graphical session, the agent runs as root: find the
// session (a Wayland socket in a user's runtime dir, else an X display) and run the clipboard
// tool as that user. Exit codes: 3 no graphical session, 4 no clipboard tool, else the tool's.
// wl-copy and xclip stay in the background to serve the selection: they must not hold our pipes.
export const CLIP_SCRIPT = `
mode=$1
as() { u=$1; shift; if [ "$(id -u)" = "$(id -u "$u")" ]; then "$@"; else runuser -u "$u" -- "$@"; fi; }
for d in /run/user/*; do
	[ -d "$d" ] || continue
	u=$(id -nu "\${d##*/}" 2>/dev/null) || continue
	for s in "$d"/wayland-*; do
		[ -S "$s" ] || continue
		command -v wl-paste >/dev/null 2>&1 || exit 4
		if [ "$mode" = get ]; then
			as "$u" env XDG_RUNTIME_DIR="$d" WAYLAND_DISPLAY="\${s##*/}" wl-paste --no-newline 2>/dev/null
			exit 0
		fi
		as "$u" env XDG_RUNTIME_DIR="$d" WAYLAND_DISPLAY="\${s##*/}" wl-copy >/dev/null 2>&1
		exit $?
	done
done
for x in /tmp/.X11-unix/X*; do
	[ -S "$x" ] || continue
	u=$(stat -c %U "$x" 2>/dev/null); [ -n "$u" ] && [ "$u" != root ] || u=$(loginctl list-users --no-legend 2>/dev/null | awk '$1 >= 1000 { print $2; exit }')
	[ -n "$u" ] || continue
	command -v xclip >/dev/null 2>&1 || exit 4
	h=$(getent passwd "$u" | cut -d: -f6)
	if [ "$mode" = get ]; then
		as "$u" env DISPLAY=":\${x##*/X}" XAUTHORITY="$h/.Xauthority" xclip -selection clipboard -o 2>/dev/null
		exit 0
	fi
	as "$u" env DISPLAY=":\${x##*/X}" XAUTHORITY="$h/.Xauthority" xclip -selection clipboard -i >/dev/null 2>&1
	exit $?
done
exit 3
`;

function clipFail(r: ExecResult): never {
  if (r.exitcode === 3) throw new QgaError('nobody is logged in to a desktop in the VM yet, so it has no clipboard');
  if (r.exitcode === 4) throw new QgaError('the VM has no clipboard tool: install "wl-clipboard" in it (or "xclip" on an X11 desktop)');
  throw new QgaError(`the VM's clipboard tool failed (exit ${r.exitcode})${r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 200)}` : ''}`);
}

/** The text on the guest's clipboard ("" when it is empty or holds something that is not text). */
export async function clipboardGet(sock: string): Promise<string> {
  const r = await guestExec(sock, '/bin/sh', ['-c', CLIP_SCRIPT, 'hqvm-clip', 'get']);
  if (r.exitcode !== 0) clipFail(r);
  return r.stdout;
}

/** Put text on the guest's clipboard. */
export async function clipboardSet(sock: string, text: string): Promise<void> {
  const r = await guestExec(sock, '/bin/sh', ['-c', CLIP_SCRIPT, 'hqvm-clip', 'set'], text);
  if (r.exitcode !== 0) clipFail(r);
}
