// Builds the static site for https://hqvm.pwa.pit.world into apps/site/dist:
//   /            landing page (footer and webring row baked in)
//   /app/        the same PWA `hqvm serve` ships, pointed at your own server
//   /install.sh  the installer
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { footerHtml, descriptor } from '@profullstack/footer';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dist = path.join(here, 'dist');
const SITE = 'https://hqvm.pwa.pit.world/';
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const nm = (p) => fs.realpathSync(path.join(root, 'node_modules', p));
const cp = (from, to) => fs.cpSync(from, to, { recursive: true, dereference: true });

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'app/vendor'), { recursive: true });
cp(path.join(root, 'web'), path.join(dist, 'app'));
cp(path.join(nm('@novnc/novnc'), 'core'), path.join(dist, 'app/vendor/novnc/core'));
cp(path.join(nm('@novnc/novnc'), 'vendor'), path.join(dist, 'app/vendor/novnc/vendor'));
cp(path.join(nm('@profullstack/css'), 'css'), path.join(dist, 'app/vendor/css/css'));
cp(path.join(nm('@profullstack/charts'), 'dist'), path.join(dist, 'app/vendor/charts/dist'));
for (const f of fs.readdirSync(path.join(dist, 'app/vendor/charts/dist'))) if (f.endsWith('.map')) fs.rmSync(path.join(dist, 'app/vendor/charts/dist', f));
fs.copyFileSync(path.join(here, 'install.sh'), path.join(dist, 'install.sh'));
if (fs.existsSync(path.join(here, 'assets'))) cp(path.join(here, 'assets'), path.join(dist, 'assets'));

const links = [
  { label: 'Web app', href: '/app/' },
  { label: 'GitHub', href: 'https://github.com/profullstack/hqvm' },
  { label: 'npm', href: 'https://www.npmjs.com/package/@profullstack/hqvm' },
  { label: 'Downloads', href: 'https://github.com/profullstack/hqvm/releases/latest' },
  { label: 'hqtui', href: 'https://hqtui.com' },
];
// Baked for the ring verifier and for readers without script; embed.js then swaps in the @latest footer in the
// browser, so a footer release reaches this static page with no rebuild.
const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const siteFooter = `<div data-profullstack-footer data-site="${SITE}" data-since="2026" data-links="${attr(JSON.stringify(links))}">
${await footerHtml({ site: SITE, links, since: 2026 })}
</div>
<script type="module" src="https://cdn.jsdelivr.net/npm/@profullstack/footer@latest/src/embed.js"></script>`;
// pit.world hosts get the pit.world network footer last (site footer, webring row, pit footer).
let pitFooter = '';
try {
  const r = await fetch('https://pit.world/snippets/footer.html?site=hqvm.pwa.pit.world', { signal: AbortSignal.timeout(8000) });
  if (r.ok) pitFooter = await r.text();
} catch { /* built offline: the site footer and ring row still render */ }
if (!pitFooter) console.warn('warning: pit.world footer snippet not fetched; rebuild when pit.world is reachable');

fs.mkdirSync(path.join(dist, '.well-known'), { recursive: true });
fs.writeFileSync(path.join(dist, '.well-known/openwebring.json'), JSON.stringify(descriptor({ site: SITE, name: 'hqvm' }), null, 2));

const has = (f) => fs.existsSync(path.join(here, 'assets', f));
const shot = (f, alt) => has(f) ? `<figure><img src="/assets/${f}" alt="${alt}" loading="lazy"><figcaption>${alt}</figcaption></figure>` : '';
const code = (s) => `<pre><code>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre>`;
const desc = 'hqvm runs QEMU virtual machines from one install: a CLI, a terminal dashboard, an MCP server for agents, an HTTP API, a web app with a browser console, a desktop app and a phone remote. Boot any .iso. No libvirt, no root.';

const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>hqvm: QEMU virtual machines from your terminal, browser, phone and agents</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${SITE}">
<meta property="og:title" content="hqvm: one QEMU VM manager, seven ways in">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${SITE}">
<meta property="og:type" content="website">
${has('pwa-list.png') ? `<meta property="og:image" content="${SITE}assets/pwa-list.png">` : ''}
<link rel="icon" href="/app/icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/app/vendor/css/css/profullstack.css">
<style>
  .hero { padding-block: var(--pf-space-8, 4rem) var(--pf-space-6, 2.5rem); }
  .hero h1 { font-size: clamp(2rem, 6vw, 3.4rem); line-height: 1.08; max-width: 18ch; }
  .lede { font-size: 1.2rem; max-width: 62ch; }
  pre { overflow-x: auto; }
  figure { margin: 0; } figure img { border-radius: var(--pf-radius, 8px); border: 1px solid var(--pf-color-border, #333); width: 100%; height: auto; }
  figcaption { font-size: .875rem; opacity: .75; margin-top: .4rem; }
  .copyline { display: flex; gap: .5rem; align-items: stretch; flex-wrap: wrap; }
  .copyline code { flex: 1 1 22rem; padding: .7rem .9rem; border: 1px solid var(--pf-color-border, #333); border-radius: var(--pf-radius, 8px); overflow-x: auto; white-space: nowrap; }
</style>
</head>
<body>
<header class="container">
  <nav class="cluster" data-justify="between" aria-label="Site">
    <a href="/"><strong>hqvm</strong></a>
    <span class="cluster">
      <a href="#install">Install</a>
      <a href="#surfaces">Surfaces</a>
      <a href="#fleet">Fleet</a>
      <a href="#agents">Agents</a>
      <a href="https://github.com/profullstack/hqvm">GitHub</a>
      <a class="button" href="/app/">Open web app</a>
    </span>
  </nav>
</header>
<main>
  <section class="container hero stack" data-space="lg">
    <p><span class="badge">v${pkg.version}</span> <span class="badge" data-tone="success">MIT</span></p>
    <h1>One QEMU VM manager, seven ways in.</h1>
    <p class="lede">hqvm runs virtual machines with plain QEMU and KVM. Boot any <code>.iso</code>, open the screen in your browser, snapshot, forward ports. The same install gives you a CLI, a terminal dashboard, an MCP server for agents, an HTTP API, an installable web app, a desktop app and a phone remote. No libvirt, no daemon you did not start, no root.</p>
    <div class="copyline" id="install">
      <code id="install-line">curl -fsSL ${SITE}install.sh | sh</code>
      <button type="button" id="copy-install">Copy</button>
    </div>
    <p><small>Or <code>npm install -g @profullstack/hqvm</code>. Needs Node 20+ and QEMU (<code>sudo apt install qemu-system-x86 qemu-utils ovmf</code> or <code>brew install qemu</code>). Linux with KVM is the fast path; macOS works on Intel with HVF and by emulation on Apple silicon.</small></p>
  </section>

  <section class="container section stack">
    <h2>Boot an ISO in one line</h2>
    ${code(`hqvm create demo --iso alpine --start        # a catalog id: downloads 64 MB, boots it
hqvm create ubuntu --iso https://releases.ubuntu.com/24.04/ubuntu-24.04.3-live-server-amd64.iso -m 4G -d 40 --uefi -s
hqvm create win11 --iso ~/Downloads/Win11.iso --compat --uefi -m 8G -d 64 -s
hqvm iso attach demo ./another.iso            # swap the CD while it runs
hqvm serve                                    # then open the console in your browser`)}
    <p>A fresh VM tries its empty disk, falls through to the CD and boots your ISO. After you install, the same VM boots from disk with nothing to change. Boot order, BIOS or UEFI, and a compatibility mode for guests without virtio drivers are one flag each.</p>
    <div class="grid" data-columns="2">${shot('pwa-console.png', 'The browser console: a VM booted from an ISO, with keys, text entry and fullscreen')}${shot('pwa-list.png', 'The web app: every VM with live CPU and memory charts')}</div>
  </section>

  <section class="container section stack" id="surfaces">
    <h2>Every surface, one vocabulary</h2>
    <p>Each surface calls the same operations by the same names, so what you learn in one works in the rest.</p>
    <div class="grid" data-columns="3">
      <article class="card stack"><h3>CLI</h3><p><code>hqvm ls</code>, <code>create</code>, <code>start</code>, <code>stop</code>, <code>snap</code>, <code>iso</code>, <code>ssh</code>, <code>screenshot</code>, <code>type</code>. Add <code>--json</code> for scripts.</p></article>
      <article class="card stack"><h3>TUI</h3><p>Run <code>hqvm</code> with no arguments for a full-screen dashboard built on <a href="https://hqtui.com">hqtui</a>: live graphs, mouse and keyboard, every action one key away.</p></article>
      <article class="card stack"><h3>MCP</h3><p><code>hqvm mcp</code> on stdio, or <code>/mcp</code> over HTTP. Agents create VMs, read the screen as an image and type into installers.</p></article>
      <article class="card stack"><h3>API</h3><p><code>hqvm serve</code> exposes REST and RPC under <code>/api/v1</code> with one bearer key, plus a websocket console.</p></article>
      <article class="card stack"><h3>Web app (PWA)</h3><p>Served by <code>hqvm serve</code>, installable, works on a phone. A noVNC console, live charts, ISO manager and snapshots. Also hosted at <a href="/app/">/app</a> for servers you run behind HTTPS.</p></article>
      <article class="card stack"><h3>Desktop and mobile</h3><p>An Electron app with the CLI bundled inside, and an Android app that controls a server on your network. <a href="https://github.com/profullstack/hqvm/releases/latest">Downloads</a>.</p></article>
    </div>
    <div class="grid" data-columns="2">${shot('tui.png', 'The terminal dashboard')}${shot('pwa-detail.png', 'VM detail: config, snapshots, port forwards and charts')}</div>
  </section>

  <section class="container section stack" id="fleet">
    <h2>Run VMs across your W3BS Fleet</h2>
    <p>If your machines are on <a href="https://w3bs.org/fleet">W3BS Fleet</a>, add <code>--on &lt;machine&gt;</code> to any command and it runs there. Nothing listens on the machine: commands travel through its fleet agent, so it works behind NAT. The web app has a Fleet tab with the same reach.</p>
    ${code(`hqvm connect w3bs                      # the account whose fleet you manage
hqvm fleet ls --status                 # every machine: online, hqvm, QEMU, KVM, VM counts
hqvm fleet install apps.buffalo        # install or upgrade hqvm there
hqvm --on apps.buffalo create w3 --iso w3bs-os -m 4G -d 40 --start    # the W3BS OS installer
hqvm --on apps.buffalo screenshot w3 -o w3.png`)}
    ${shot('pwa-fleet.png', 'The Fleet tab: every machine with its hqvm, QEMU and KVM status')}
    <h3>Accounts</h3>
    <p><code>hqvm connect coinpay</code> links a <a href="https://coinpayportal.com">CoinPay</a> account with OAuth 2.1 and PKCE. After that, the web and desktop apps offer Sign in with CoinPay on the machine itself, so there is no key to paste. The account is matched by its CoinPay id, never by email.</p>
  </section>

  <section class="container section stack" id="agents">
    <h2>Give your agent a computer</h2>
    <p>An agent with the hqvm MCP server can build a machine, watch its screen and drive it: <code>create</code>, <code>screenshot</code>, <code>type_text</code>, <code>send_keys</code>, <code>snapshot_create</code>. Snapshot before a risky step and roll back if it goes wrong.</p>
    ${code(`# Claude Code
claude mcp add hqvm -- hqvm mcp

# Any MCP client (stdio)
{ "mcpServers": { "hqvm": { "command": "hqvm", "args": ["mcp"] } } }

# Over HTTP, from another machine
hqvm serve -H 0.0.0.0      # prints the URL and the key; MCP is at /mcp with the same Bearer key`)}
    <h3>The API in three calls</h3>
    ${code(`KEY=$(hqvm key)
curl -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \\
     -d '{"name":"demo","iso":"alpine","start":true}' http://127.0.0.1:7780/api/v1/vms
curl -H "Authorization: Bearer $KEY" http://127.0.0.1:7780/api/v1/vms/demo/screenshot.png -o demo.png
curl -H "Authorization: Bearer $KEY" -X POST http://127.0.0.1:7780/api/v1/vms/demo/stop`)}
  </section>

  <section class="container section stack">
    <h2>What it does</h2>
    <div class="grid" data-columns="2">
      <ul>
        <li>Boot from any ISO: a path, a URL, the local store or a small catalog</li>
        <li>BIOS or UEFI (OVMF), virtio or compatibility hardware</li>
        <li>Live CD swap and eject, boot order per VM</li>
        <li>Snapshots, including memory on a running VM</li>
        <li>Clone a VM, grow its disk</li>
      </ul>
      <ul>
        <li>Port forwards bound to loopback, <code>hqvm ssh</code> straight in</li>
        <li>Browser console (noVNC) with one-time tickets</li>
        <li>Screenshots, typed text and key combos from any surface</li>
        <li>Live CPU and memory history per VM</li>
        <li>Manage another machine: <code>hqvm login &lt;url&gt; &lt;key&gt;</code>, or your whole W3BS Fleet with <code>--on</code></li>
        <li>W3BS OS in the ISO catalog (<code>--iso w3bs-os</code>)</li>
      </ul>
    </div>
    <p>VMs are ordinary QEMU processes owned by you, stored under <code>~/.local/share/hqvm</code>. They keep running when the dashboard or the server exits. The API key is full access: keep the server on loopback or your LAN, and put HTTPS in front of it before exposing it further.</p>
  </section>
</main>
${siteFooter}
${pitFooter}
<script>
  document.getElementById('copy-install').addEventListener('click', async (e) => {
    try { await navigator.clipboard.writeText(document.getElementById('install-line').textContent); e.target.textContent = 'Copied'; }
    catch { e.target.textContent = 'Select and copy'; }
    setTimeout(() => (e.target.textContent = 'Copy'), 2000);
  });
</script>
</body>
</html>
`;
fs.writeFileSync(path.join(dist, 'index.html'), html);
fs.writeFileSync(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`);
fs.writeFileSync(path.join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>${SITE}</loc></url>\n<url><loc>${SITE}app/</loc></url>\n</urlset>\n`);
fs.writeFileSync(path.join(dist, 'llms.txt'), `# hqvm\n\n> ${desc}\n\n- Install: \`curl -fsSL ${SITE}install.sh | sh\` or \`npm install -g @profullstack/hqvm\`\n- Source and docs: https://github.com/profullstack/hqvm (README.md covers every command, the API and the MCP tools)\n- MCP: \`hqvm mcp\` (stdio) or \`hqvm serve\` then POST /mcp with \`Authorization: Bearer <hqvm key>\`\n- API: \`hqvm serve\`, then /api/v1 (GET /api/v1/ops lists every operation)\n- Web app: ${SITE}app/\n`);
console.log(`site built: ${dist} (${pitFooter ? 'with' : 'WITHOUT'} pit footer)`);
