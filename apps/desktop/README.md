# hqvm desktop

The desktop app for hqvm (`@profullstack/hqvm`), a QEMU VM manager. It is an Electron shell around the
same server the CLI runs: the main process starts the hqvm API on `127.0.0.1` (a free port, the
machine key from `~/.config/hqvm/key`) and the window is the web app that server serves. The `hqvm`
command line tool is bundled inside the app, so one install gives both and needs no system Node.

Linux (AppImage, deb) and macOS (dmg). No Windows build: the core needs unix sockets and `/proc`.

VMs are daemonized QEMU processes. Quitting the app closes the API and leaves the VMs running.

## Build

```sh
# 1. build the root package
cd ../.. && pnpm install && pnpm build

# 2. build the app
cd apps/desktop
npm install
npm run pack            # unpacked app in release/linux-unpacked (fast, for testing)
npm run dist            # installers for this OS in release/
npm run dist -- --linux # or --mac
```

This directory uses npm, not the root's pnpm. `npm run clean` removes `cli/` and `release/`.

To run from source: `npm run stage && npm start`. If npm skipped Electron's download script
(npm 11 asks before running install scripts), run `node node_modules/electron/install.js` once.

## How the root package gets in

`npm run stage` (`scripts/stage.mjs`) builds `cli/`:

1. `npm pack` of the repo root, unpacked into `cli/`: exactly the published files (`dist/`, `web/`).
2. Production dependencies installed there from the root `pnpm-lock.yaml` with a flat
   `node_modules` (`pnpm install --prod --frozen-lockfile`, hoisted linker). If pnpm or the lockfile
   is missing it falls back to `npm install --omit=dev`. `HQVM_STAGE_NPM=1` forces npm.

electron-builder copies `cli/` to `resources/cli` (`extraResources`, outside the asar). The main
process imports `resources/cli/dist/index.js` for `serve()`, and the CLI runs from the same files.
The asar holds only `src/` (the Electron shell). `HQVM_ROOT=/path/to/repo` stages from another
checkout, which is how a git worktree builds against the main one.

## The `hqvm` command

The CLI runs on the app's own Node:

```sh
ELECTRON_RUN_AS_NODE=1 exec "<app binary>" "<resources>/bin/hqvm-cli.cjs" "$@"
```

`hqvm-cli.cjs` loads `resources/cli/dist/cli.js`. It exists because commander, seeing
`process.versions.electron`, reads arguments as a packaged Electron app would (from `argv[1]`).

| Install | Where `hqvm` comes from |
| --- | --- |
| deb | `/usr/bin/hqvm` links to `/opt/hqvm/resources/bin/hqvm` (post-install). The app is `hqvm-desktop`. |
| AppImage, dmg | Menu: hqvm > Install hqvm Command Line Tool writes `~/.local/bin/hqvm`. |

An AppImage mounts at a different path on every run, so its shim goes through a small loader kept
in `~/.config/hqvm-desktop/`. Run the menu item again if you move the app.

## What the app adds to the web app

- Menu: New VM, Open Data Folder, Copy API Key, Copy MCP Config, Install hqvm Command Line Tool,
  Connect to Another Server (URL + key of another `hqvm serve`), Quit.
- Tray icon listing VMs with start, stop and open console.
- A console in its own window: any `window.open` of `<origin>/#key=...&console=<vm>` opens a
  window titled with the VM name. `hqvm://console/<vm>` and `hqvm://new` do the same from outside.
- A warning with the install command when QEMU is missing.
- Links to other sites open in the system browser. Windows only ever load the hqvm server's origin,
  with `contextIsolation` on, `nodeIntegration` off and the renderer sandboxed.

Contract with the web app: "New VM" sets `location.hash = '#new'` and dispatches a
`hqvm:new-vm` event on `window`.

## Files

| Path | What |
| --- | --- |
| `src/main.mjs` | main process |
| `src/connect.html`, `src/preload.cjs` | the "Connect to another server" dialog and its bridge |
| `scripts/stage.mjs` | stages the root package into `cli/` |
| `scripts/icon.mjs` | renders `build/icon.svg` to the PNGs with headless Chrome (`npm run icon`) |
| `build/hqvm`, `build/hqvm-cli.cjs` | the CLI shim and entry shipped in `resources/bin` |
| `build/after-install.sh`, `build/after-remove.sh` | deb scripts (electron-builder's defaults plus the `/usr/bin/hqvm` link) |
| `electron-builder.config.cjs` | packaging config; the version comes from the root `package.json` |

## Releases

`.github/workflows/desktop.yml` builds on every `v*` tag (and on manual dispatch) and attaches the
AppImage, deb and dmg files to the GitHub release.

The macOS build is ad-hoc signed, not notarized (no Developer ID yet). First launch needs
right-click > Open, or `xattr -cr /Applications/hqvm.app`.

On Linux without unprivileged user namespaces (Ubuntu 24.04+ restricts them), the AppImage starts
with `--no-sandbox` on its own; the deb installs an AppArmor profile so the sandbox stays on.
