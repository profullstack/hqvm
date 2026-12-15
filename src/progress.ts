// Download progress for the CLI: one redrawn line on a terminal, a line per 10% when piped.
export interface Progress { name: string; got: number; total: number; pct?: number }

const size = (n: number) => n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + ' GB' : n >= 1 << 20 ? (n / (1 << 20)).toFixed(0) + ' MB' : n >= 1024 ? (n / 1024).toFixed(0) + ' KB' : n + ' B';
const clock = (sec: number) => sec >= 3600 ? `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m` : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** Percent done, or null when the server sent no content-length and no percentage. */
export function percent(p: Progress): number | null {
  if (p.total > 0) return Math.min(100, Math.floor((p.got / p.total) * 100));
  return typeof p.pct === 'number' ? Math.min(100, Math.max(0, Math.floor(p.pct))) : null;
}

/** One line: `name  [#####-----]  42%  2.50 GB/5.90 GB  31 MB/s  eta 1:49`, cut to fit `width`. */
export function renderBar(p: Progress, o: { width?: number; bytesPerSec?: number } = {}): string {
  const width = Math.max(20, o.width ?? 80);
  const pct = percent(p);
  const tail: string[] = [];
  if (pct !== null) tail.push(String(pct).padStart(3) + '%');
  if (p.got > 0) tail.push(p.total > 0 ? `${size(p.got)}/${size(p.total)}` : size(p.got));
  if (o.bytesPerSec && o.bytesPerSec > 0) {
    tail.push(`${size(o.bytesPerSec)}/s`);
    if (p.total > p.got) tail.push(`eta ${clock((p.total - p.got) / o.bytesPerSec)}`);
  }
  // Drop the least useful columns first when the terminal is narrow.
  let right = tail.join('  ');
  while (tail.length > 1 && right.length > width - 14) { tail.pop(); right = tail.join('  '); }
  if (pct === null) return `${p.name}  ${right || 'downloading'}`.slice(0, width);
  // A fixed bar width, so it does not jump as the numbers beside it grow; the name takes what is left.
  const room = width - right.length - 4;
  const cells = Math.max(4, Math.min(30, Math.floor(width / 4), room));
  const nameRoom = room - cells - 2;
  const name = nameRoom >= 6 ? (p.name.length > nameRoom ? p.name.slice(0, nameRoom - 1) + '…' : p.name) + '  ' : '';
  const full = Math.round((pct / 100) * cells);
  return `${name}[${'#'.repeat(full)}${'-'.repeat(cells - full)}]  ${right}`;
}

export interface Reporter { update(p: Progress): void; done(): void }

/** Draws to `stream` (stderr by default, so stdout stays clean for the result). */
export function reporter(stream: { write(s: string): unknown; isTTY?: boolean; columns?: number } = process.stderr, now: () => number = Date.now): Reporter {
  const tty = !!stream.isTTY;
  let started = -1, lastDraw = 0, lastStep = -1, drawn = false, last: Progress | null = null;
  // Speed over a short window, so it follows the link instead of averaging in a slow start.
  const samples: { t: number; got: number }[] = [];
  const speed = (p: Progress, t: number) => {
    samples.push({ t, got: p.got });
    while (samples.length > 2 && t - samples[0].t > 5000) samples.shift();
    const a = samples[0];
    return t > a.t && p.got > a.got ? ((p.got - a.got) / (t - a.t)) * 1000 : 0;
  };
  return {
    update(p) {
      const t = now();
      if (started < 0) started = t;
      last = p;
      const bps = speed(p, t);
      if (tty) {
        if (drawn && t - lastDraw < 100 && percent(p) !== 100) return;
        lastDraw = t; drawn = true;
        stream.write('\r\x1b[2K' + renderBar(p, { width: (stream.columns || 80) - 1, bytesPerSec: bps }));
        return;
      }
      const pct = percent(p);
      const step = pct === null ? Math.floor((t - started) / 15000) : Math.floor(pct / 10);
      if (step === lastStep) return;
      lastStep = step;
      stream.write(`downloading ${renderBar(p, { width: 200, bytesPerSec: bps }).replace(/\[[#-]+\]\s+/, '')}\n`);
    },
    done() {
      if (!last) return;
      if (tty && drawn) stream.write('\r\x1b[2K');
      const sec = Math.max(0, (now() - started) / 1000);
      const bytes = Math.max(last.got, last.total);
      stream.write(`downloaded ${last.name}${bytes ? `  ${size(bytes)}` : ''}${sec >= 1 ? ` in ${clock(sec)}` : ''}\n`);
      last = null;
    },
  };
}
