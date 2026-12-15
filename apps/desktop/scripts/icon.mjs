#!/usr/bin/env node
// Renders build/icon.svg to build/icon.png (1024x1024) and build/icons/NxN.png with headless Chrome,
// because that is the one SVG rasterizer every dev box here has. The PNG is committed, so this only
// runs when the SVG changes: `npm run icon`. electron-builder makes the .icns from icon.png.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const build = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');
const chrome = process.env.CHROME || ['google-chrome', 'chromium', 'chromium-browser'].find((b) => {
  try { execFileSync('which', [b], { stdio: 'ignore' }); return true; } catch { return false; }
});
if (!chrome) { console.error('icon: no Chrome/Chromium found (set CHROME=/path/to/chrome)'); process.exit(1); }
const tmp = fs.mkdtempSync(path.join(process.env.CLAUDE_JOB_DIR ? path.join(process.env.CLAUDE_JOB_DIR, 'tmp') : os.tmpdir(), 'hqvm-icon-'));
const html = path.join(tmp, 'icon.html');
fs.writeFileSync(html, `<!doctype html><style>html,body{margin:0;background:transparent;overflow:hidden}img{display:block;width:100vw;height:100vw}</style><img src="data:image/svg+xml;base64,${fs.readFileSync(path.join(build, 'icon.svg')).toString('base64')}">`);
const shot = (size, out) => execFileSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000', `--window-size=${size},${size}`, `--user-data-dir=${path.join(tmp, 'profile')}`, `--screenshot=${out}`, 'file://' + html], { stdio: 'ignore' });
shot(1024, path.join(build, 'icon.png')); // macOS .icns source, and the window/tray icon
fs.mkdirSync(path.join(build, 'icons'), { recursive: true });
for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) shot(n, path.join(build, 'icons', `${n}x${n}.png`)); // Linux hicolor sizes
fs.rmSync(tmp, { recursive: true, force: true });
console.log('wrote build/icon.png and build/icons/');
