// Minimal QMP (QEMU Machine Protocol) client: one short-lived connection per call.
import net from 'node:net';

export class QmpError extends Error {}

export function qmp<T = unknown>(sock: string, execute: string, args?: Record<string, unknown>, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock);
    let buf = '';
    let stage = 0; // 0 greeting, 1 capabilities, 2 command
    const timer = setTimeout(() => done(new QmpError(`QMP timeout running ${execute}`)), timeoutMs);
    const done = (err: Error | null, val?: T) => {
      clearTimeout(timer);
      c.destroy();
      if (err) reject(err); else resolve(val as T);
    };
    c.on('error', (e) => done(new QmpError(`QMP connect failed: ${e.message}`)));
    c.on('data', (d) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.event) continue;
        if (stage === 0 && msg.QMP) {
          stage = 1;
          c.write(JSON.stringify({ execute: 'qmp_capabilities' }) + '\n');
        } else if (stage === 1) {
          if (msg.error) return done(new QmpError(msg.error.desc));
          stage = 2;
          c.write(JSON.stringify(args ? { execute, arguments: args } : { execute }) + '\n');
        } else if (stage === 2) {
          if (msg.error) return done(new QmpError(msg.error.desc));
          return done(null, msg.return as T);
        }
      }
    });
  });
}

/** Run a human monitor command (savevm, loadvm, info ...) and return its text output. */
export async function hmp(sock: string, commandLine: string, timeoutMs = 120000): Promise<string> {
  return qmp<string>(sock, 'human-monitor-command', { 'command-line': commandLine }, timeoutMs);
}
