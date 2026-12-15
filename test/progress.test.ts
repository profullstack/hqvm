import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBar, percent, reporter } from '../src/progress.ts';

const GB = 1 << 30, MB = 1 << 20;

test('the bar shows percent, sizes, speed and eta, and fits the width', () => {
  const line = renderBar({ name: 'ubuntu.iso', got: 1.5 * GB, total: 6 * GB }, { width: 80, bytesPerSec: 30 * MB });
  assert.match(line, /^ubuntu\.iso  \[#+-+\]   25%  1\.50 GB\/6\.00 GB  30 MB\/s  eta 2:33$/);
  assert.ok(line.length <= 80);
  const cells = /\[([#-]+)\]/.exec(line)![1];
  assert.equal(cells.split('#').length - 1, Math.round(cells.length / 4));
});
test('a narrow terminal drops columns and shortens the name instead of wrapping', () => {
  for (const width of [20, 30, 40, 60]) {
    const line = renderBar({ name: 'ubuntu-26.04.1-desktop-amd64.iso', got: 3 * GB, total: 6 * GB }, { width, bytesPerSec: 30 * MB });
    assert.ok(line.length <= width, `${width}: ${line}`);
    assert.match(line, /50%/);
  }
});
test('no content-length means no bar, only bytes so far', () => {
  assert.equal(percent({ name: 'x.iso', got: 5 * MB, total: 0 }), null);
  assert.equal(renderBar({ name: 'x.iso', got: 5 * MB, total: 0 }), 'x.iso  5 MB');
  assert.equal(percent({ name: 'x.iso', got: 0, total: 0, pct: 40 }), 40);
});
test('on a terminal the line is redrawn in place and cleared at the end', () => {
  let out = '', t = 0;
  const r = reporter({ write: (s) => { out += s; }, isTTY: true, columns: 80 }, () => t);
  r.update({ name: 'a.iso', got: 0, total: 100 * MB });
  t = 50; r.update({ name: 'a.iso', got: 10 * MB, total: 100 * MB });
  t = 2000; r.update({ name: 'a.iso', got: 50 * MB, total: 100 * MB });
  t = 4000; r.update({ name: 'a.iso', got: 100 * MB, total: 100 * MB });
  r.done();
  assert.equal(out.split('\r\x1b[2K').length - 1, 4, 'the 50 ms update is throttled; three draws and one clear');
  assert.match(out, /50%  50 MB\/100 MB  25 MB\/s  eta 0:02/);
  assert.ok(out.endsWith('downloaded a.iso  100 MB in 0:04\n'));
  assert.ok(!out.slice(0, -1).includes('\n'));
});
test('piped output gets one line per 10% and no control characters', () => {
  let out = '', t = 0;
  const r = reporter({ write: (s) => { out += s; } }, () => t);
  for (let i = 0; i <= 100; i++) { t = i * 100; r.update({ name: 'a.iso', got: i * MB, total: 100 * MB }); }
  r.done();
  const lines = out.trimEnd().split('\n');
  assert.equal(lines.length, 12);
  assert.match(lines[5], /^downloading a\.iso  +50%  50 MB\/100 MB/);
  assert.ok(!out.includes('\x1b') && !out.includes('\r'));
});
test('nothing is printed when nothing was downloaded', () => {
  let out = '';
  reporter({ write: (s) => { out += s; }, isTTY: true }).done();
  assert.equal(out, '');
});
