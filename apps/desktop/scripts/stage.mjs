#!/usr/bin/env node
// Stages the root package (@profullstack/hqvm) into apps/desktop/cli/ with production deps only.
//
//   cli/package.json, cli/dist/, cli/web/      exactly what `npm pack` would publish (the "files" list)
//   cli/node_modules/                          production deps, flat (no symlinks), from the root lockfile
//
// That one directory is both halves of the app: the Electron main process imports cli/dist/index.js to
// host the API, and electron-builder ships the same directory as extraResources so the `hqvm` shim can
// run cli/dist/cli.js with the app's own Node (ELECTRON_RUN_AS_NODE). Build the root first: `pnpm build`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// HQVM_ROOT: stage from another checkout of the repo (e.g. the main one, from a git worktree).
const root = path.resolve(process.env.HQVM_ROOT || path.join(desktop, '..', '..'));
const out = path.join(desktop, 'cli');
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });

for (const f of ['dist/index.js', 'dist/cli.js', 'web/index.html']) {
  if (!fs.existsSync(path.join(root, f))) { console.error(`stage: ${f} is missing at the repo root. Run "pnpm install && pnpm build" there first.`); process.exit(1); }
}

// Scratch goes next to the output, never in /tmp (dev boxes here have a small tmpfs quota).
const tmp = fs.mkdtempSync(path.join(process.env.HQVM_STAGE_TMP || desktop, '.stage-'));
try {
  sh('npm', ['pack', '--ignore-scripts', '--pack-destination', tmp], root);
  const tgz = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  sh('tar', ['-xzf', path.join(tmp, tgz), '--strip-components=1', '-C', out]);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Production deps. The root is a pnpm project, so use its lockfile when we can: same versions the
// tests ran against. node-linker=hoisted gives a plain node_modules tree that survives being copied
// into an installer. Without pnpm or a lockfile, npm resolves the same ranges from package.json.
const lock = path.join(root, 'pnpm-lock.yaml');
let installed = false;
if (!process.env.HQVM_STAGE_NPM && fs.existsSync(lock)) {
  fs.copyFileSync(lock, path.join(out, 'pnpm-lock.yaml'));
  // An empty workspace file stops pnpm from walking up and adopting a parent workspace.
  fs.writeFileSync(path.join(out, 'pnpm-workspace.yaml'), 'packages: []\n');
  try {
    sh('pnpm', ['install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--config.node-linker=hoisted', '--config.confirmModulesPurge=false'], out);
    installed = true;
  } catch (e) {
    console.warn(`stage: pnpm install failed (${e.message.split('\n')[0]}); falling back to npm`);
    fs.rmSync(path.join(out, 'node_modules'), { recursive: true, force: true });
  }
  for (const f of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) fs.rmSync(path.join(out, f), { force: true });
}
if (!installed) sh('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'], out);

// Fail here, not on a user's machine: the server needs these at runtime.
for (const p of ['dist/index.js', 'dist/cli.js', 'web/index.html', 'node_modules/hono/package.json', 'node_modules/ws/package.json', 'node_modules/commander/package.json', 'node_modules/@novnc/novnc/package.json', 'node_modules/@profullstack/css/package.json', 'node_modules/@profullstack/charts/package.json']) {
  if (!fs.existsSync(path.join(out, p))) { console.error(`stage: cli/${p} is missing after staging`); process.exit(1); }
}
if (fs.existsSync(path.join(out, 'node_modules', 'typescript'))) { console.error('stage: devDependencies leaked into cli/node_modules'); process.exit(1); }
const du = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? du(path.join(d, e.name)) : e.isFile() ? fs.statSync(path.join(d, e.name)).size : 0), 0);
const v = JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')).version;
console.log(`staged @profullstack/hqvm ${v} into cli/ (${(du(out) / 1048576).toFixed(1)} MB, ${installed ? 'pnpm lockfile' : 'npm'})`);
