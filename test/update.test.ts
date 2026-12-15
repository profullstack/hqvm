import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newer, installOf, latestVersion } from '../src/update.ts';

test('version comparison is numeric, not alphabetical', () => {
  assert.ok(newer('0.1.10', '0.1.9'));
  assert.ok(newer('1.0.0', '0.9.9'));
  assert.ok(newer('v0.2.0', '0.1.2'));
  assert.ok(!newer('0.1.2', '0.1.2'));
  assert.ok(!newer('0.1.1', '0.1.2'));
});
test('the installer is picked from where the files live', () => {
  const g = installOf('/home/u/.local/share/mise/installs/node/24/lib/node_modules/@profullstack/hqvm/dist/update.js');
  assert.equal(g.kind, 'global');
  assert.deepEqual(g.kind === 'global' && [g.cmd, ...g.args('0.1.3')], ['npm', 'install', '-g', '@profullstack/hqvm@0.1.3']);
  const pn = installOf('/home/u/.local/share/pnpm/global/5/node_modules/@profullstack/hqvm/dist/update.js');
  assert.equal(pn.kind === 'global' && pn.cmd, 'pnpm');
  const bun = installOf('/home/u/.bun/install/global/node_modules/@profullstack/hqvm/dist/update.js');
  assert.equal(bun.kind === 'global' && bun.cmd, 'bun');
  const src = installOf('/home/u/src/hqvm/dist/update.js');
  assert.match(src.kind === 'manual' ? src.how : '', /git pull/);
  const desk = installOf('/opt/hqvm-desktop/resources/app.asar/cli/dist/update.js');
  assert.match(desk.kind === 'manual' ? desk.how : '', /desktop/);
  const npx = installOf('/home/u/.npm/_npx/ab12/node_modules/@profullstack/hqvm/dist/update.js');
  assert.match(npx.kind === 'manual' ? npx.how : '', /npx/);
});
test('a copy inside a project is not updated globally', () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'hqvm-proj-'));
  fs.writeFileSync(path.join(proj, 'package.json'), '{}');
  const dep = installOf(path.join(proj, 'node_modules/@profullstack/hqvm/dist/update.js'));
  assert.match(dep.kind === 'manual' ? dep.how : '', /dependency of a project/);
  fs.rmSync(proj, { recursive: true, force: true });
});
test('the latest version comes from the registry, and a bad answer is an error', async () => {
  assert.equal(await latestVersion((async () => new Response('{"version":"9.9.9"}')) as any), '9.9.9');
  await assert.rejects(latestVersion((async () => new Response('nope', { status: 503 })) as any), /HTTP 503/);
});
