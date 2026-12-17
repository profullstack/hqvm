# hqvm

One QEMU VM manager, seven ways in: a **CLI**, a **terminal dashboard**, an **MCP server**, an
**HTTP API**, an installable **web app** with a browser console, a **desktop app** and a
**phone remote**. Boot any `.iso`. No libvirt, no root, no daemon you did not start.

Site: <https://hqvm.pwa.pit.world> · npm: `@profullstack/hqvm` · MIT

```sh
curl -fsSL https://hqvm.pwa.pit.world/install.sh | sh
# or
npm install -g @profullstack/hqvm
```

Needs Node 20+ and QEMU:

| | |
| --- | --- |
| Debian, Ubuntu | `sudo apt install qemu-system-x86 qemu-utils ovmf` |
| Fedora | `sudo dnf install qemu-kvm qemu-img edk2-ovmf` |
| Arch | `sudo pacman -S qemu-base edk2-ovmf` |
| macOS | `brew install qemu` |

Linux with KVM is the fast path (`sudo usermod -aG kvm $USER`, then log in again). macOS uses
HVF on Intel and software emulation on Apple silicon (guests are x86-64). Windows hosts are not
supported; use the web app or the phone app against a Linux or macOS machine.

## Boot an ISO

```sh
hqvm create demo --iso alpine --start     # catalog id: downloads 64 MB and boots it
hqvm create ubuntu --iso https://releases.ubuntu.com/24.04/ubuntu-24.04.3-live-server-amd64.iso -m 4G -d 40 --uefi -s
hqvm create win11 --iso ~/Downloads/Win11.iso --compat --uefi -m 8G -d 64 -s
hqvm serve                                # open the printed URL: the console is in the browser
```

`--iso` takes a file path, an http(s) URL (downloaded into the store once), a name from
`hqvm iso ls` or an id from `hqvm iso catalog`.

Boot order is `auto` by default: the disk first, then the CD. A new VM has an empty disk, so it
falls through to your ISO; once you install, the same VM boots from disk with nothing to change.
Force it either way with `--boot cdrom` or `--boot disk` (`hqvm set <vm> -b cdrom` later).
`hqvm iso attach <vm> <iso>` swaps the CD on a running VM; `hqvm iso eject <vm>` removes it.

`--compat` gives the guest a SATA disk, an e1000 network card and standard VGA instead of
virtio, for installers that have no virtio drivers (Windows). `--uefi` uses OVMF.

## CLI

```
hqvm ls                              list VMs
hqvm create <vm> [--iso ..] [-c cpus] [-m 2G] [-d 20] [-b auto|disk|cdrom] [--uefi] [--compat] [-p host:guest] [-s]
hqvm start|stop|kill|pause|resume|reset|info <vm>
hqvm set <vm> [-c ..] [-m ..] [-b ..] [-p host:guest] [--notes ..]
hqvm rm <vm> [-f]                    delete a VM and its disk
hqvm clone <vm> <new>                copy a stopped VM
hqvm resize <vm> <gb>                grow a stopped VM's disk
hqvm iso ls|catalog|add <url|id|path>|rm <name>|attach <vm> <iso>|eject <vm>
hqvm snap ls|create|restore|rm <vm> [name]
hqvm ssh <vm> [user]                 through the forward to guest port 22
hqvm screenshot <vm> [-o file.png]
hqvm type <vm> 'text\n'              type into the VM
hqvm copy <vm>                       print the VM's clipboard
hqvm paste <vm> [text]               put text (or stdin) on the VM's clipboard
hqvm keys <vm> ctrl-alt-delete ret   press key combos
hqvm serial <vm>                     tail the serial console
hqvm host                            KVM, QEMU version, CPU, memory
hqvm fleet ls|status|install         your W3BS Fleet machines
hqvm call <op> '<json>'              any operation by name
hqvm serve [-p 7780] [-H 0.0.0.0]    API + web app + MCP over HTTP
hqvm tui                             dashboard (also what plain `hqvm` opens)
hqvm desktop [--update] [--path]     open the desktop app (downloads it on first use)
hqvm mcp                             MCP server on stdio
hqvm key                             this machine's API key
hqvm login <url> <key> / logout      manage another machine by default
```

Every command takes `--json`. `--url` and `--key` (or `HQVM_URL` and `HQVM_KEY`) point one
command at a remote server.

Each VM gets a free host port forwarded to guest port 22 unless you pass `-p`. Forwards listen on
`127.0.0.1` only. Networking is QEMU user mode, so nothing needs root and the guest reaches the
internet through the host.

Snapshots taken while a VM runs include memory, so a restore resumes at that instant.

## W3BS Fleet

If your machines are on [W3BS Fleet](https://w3bs.org/fleet), hqvm can run VMs on any of them
from where you sit. Nothing listens on the machine: commands travel through its fleet agent.

```sh
hqvm fleet ls --status                 # every machine: online, hqvm, QEMU, KVM, VM counts
hqvm fleet install apps.buffalo        # install or upgrade hqvm there
hqvm --on apps.buffalo create w3 --iso w3bs-os -m 4G -d 40 --start   # W3BS OS installer, on that machine
hqvm --on apps.buffalo ls
hqvm --on apps.buffalo screenshot w3 -o w3.png
hqvm --on apps.buffalo type w3 '2\n'
hqvm --on apps.buffalo tui             # the dashboard, for that machine
```

`--on` works with every command. It needs the `w3bs` CLI signed in on your side
(`w3bs login`), and on the machine `w3bs fleet allow-exec on` plus the Run commands permission
at w3bs.org/fleet. The API takes the same switch (`POST /api/v1/rpc {op, args, on}`), MCP has
`fleet_list`, `fleet_status`, `fleet_install` and `fleet_call`, and the web app has a Fleet tab.
The live console is local to each machine's own `hqvm serve`; over the fleet you get screenshots
and typed keys.

The catalog id `w3bs-os` is the [W3BS OS](https://w3bs.org/os) installer ISO.

## Accounts

```sh
hqvm connect coinpay     # OAuth 2.1 (PKCE): opens CoinPay in your browser; over SSH, paste the address back
hqvm connect w3bs        # signs the w3bs CLI in; this is the account whose fleet you manage
hqvm whoami              # what is connected
hqvm disconnect coinpay
```

Once a CoinPay account is connected, `hqvm serve` shows **Sign in with CoinPay** when you open it
on the machine itself (browser or desktop app), so you do not paste the key. The account is
matched by its CoinPay id (`sub`), never by email; only the connected account gets in. From
another device, use the key.

## TUI

`hqvm` with no arguments opens the dashboard, built on [hqtui](https://hqtui.com). Mouse and
keyboard both work. Press `?` for the keys.

## Web app

`hqvm serve` prints a link that signs you in. The app lists VMs with live CPU and memory charts,
creates VMs from an ISO, manages snapshots and the ISO store, and opens a VM's screen in the page
(noVNC) with Ctrl+Alt+Del, special keys and a text box for phones. It installs as a PWA.

The same app is hosted at <https://hqvm.pwa.pit.world/app/> and can talk to your server, but a
page served over HTTPS may only call an HTTPS server. For a server on `http://`, open the app
from the server itself.

The app is styled with [`@profullstack/css`](https://profullstack.com/css/docs/) and its charts
are [`@profullstack/charts`](https://profullstack.com/charts/).

## MCP

```sh
claude mcp add hqvm -- hqvm mcp
```

```json
{ "mcpServers": { "hqvm": { "command": "hqvm", "args": ["mcp"] } } }
```

Over HTTP: `hqvm serve`, then `POST /mcp` with `Authorization: Bearer <key>` (streamable HTTP,
stateless).

Tools: `host`, `list`, `get`, `create`, `start`, `stop`, `kill`, `pause`, `resume`, `reset`,
`remove`, `update`, `iso_attach`, `iso_eject`, `iso_list`, `iso_catalog`, `iso_add`, `iso_remove`,
`snapshots`, `snapshot_create`, `snapshot_restore`, `snapshot_delete`, `clone`, `resize`,
`screenshot` (returns an image), `type_text`, `send_keys`, `clipboard_get`, `clipboard_set`, `serial`, `fleet_list`, `fleet_status`,
`fleet_install`, `fleet_call`.

An agent can install an operating system by looping `screenshot`, `type_text` and `send_keys`.

## API

`hqvm serve` listens on `127.0.0.1:7780`. Send the key from `hqvm key` as
`Authorization: Bearer <key>`.

| | |
| --- | --- |
| `GET /api/health` | no key needed |
| `GET /api/v1/vms`, `POST /api/v1/vms` | list, create (same fields as the `create` tool) |
| `GET`, `PATCH`, `DELETE /api/v1/vms/:name` | read, change settings, delete (`?force=1`) |
| `POST /api/v1/vms/:name/:action` | any VM operation: `start`, `stop`, `iso_attach`, `snapshot_create`, `type_text` ... with its arguments as JSON |
| `GET /api/v1/vms/:name/screenshot.png` | the screen now |
| `GET /api/v1/vms/:name/stats`, `GET /api/v1/stats` | CPU and memory history |
| `POST /api/v1/vms/:name/console` | a one-time ticket and websocket path for a VNC (RFB) stream |
| `GET /api/v1/isos`, `POST /api/v1/isos {src}`, `DELETE /api/v1/isos/:name`, `GET /api/v1/isos/catalog` | ISO store |
| `POST /api/v1/rpc {op, args}` | call any operation by name; `GET /api/v1/ops` lists them |
| `POST /mcp` | MCP over HTTP |

The key is full access: read, write and delete. Bind to `0.0.0.0` only on a network you trust,
and put HTTPS in front before exposing a server to the internet.

## Desktop and mobile

- **Desktop** (`apps/desktop`): Electron. It runs the server inside the app and bundles the CLI,
  so one install gives both. Builds for Linux and macOS are attached to each
  [release](https://github.com/profullstack/hqvm/releases). `hqvm desktop` opens it: an installed
  app if there is one, otherwise it downloads the AppImage to `~/.local/share/hqvm/desktop/`
  (Linux x86_64) or the dmg to `~/Downloads` (macOS) first. `--update` fetches the newest build,
  `--path` prints where the app is. It needs a display: over SSH use `hqvm tui` or `hqvm serve`.
- **Mobile** (`apps/mobile`): Expo. A remote for a server on your network
  (`hqvm serve -H 0.0.0.0`): list, start and stop VMs, watch the screen, type, open the live
  console. An Android APK is attached to each release.

## Where things live

| | |
| --- | --- |
| `~/.local/share/hqvm/vms/<name>/` | `vm.json`, `disk.qcow2`, serial log, sockets |
| `~/.local/share/hqvm/isos/` | the ISO store |
| `~/.config/hqvm/key` | the API key (`HQVM_KEY` overrides it) |

`HQVM_HOME` and `HQVM_CONFIG` move them. `HQVM_QEMU`, `HQVM_QEMU_IMG` and `HQVM_ACCEL`
(`kvm`, `hvf`, `tcg`) override what is detected.

VMs are ordinary QEMU processes that belong to you. They keep running when the dashboard or the
server exits.

## Use it as a library

```js
import { create, start, screenshot, serve } from '@profullstack/hqvm';
await create({ name: 'demo', iso: 'alpine', start: true });
```

## Develop

```sh
pnpm install && pnpm build && pnpm test
node dist/cli.js host
node apps/site/build.mjs      # the hqvm.pwa.pit.world site
```

## Shared clipboard

The console shares the clipboard with the machine you are sitting at. Copy inside the VM (Ctrl+C,
or Copy from a menu) and it is on your clipboard a moment later; copy something outside, go back to
the console, and Ctrl+V (Ctrl+Shift+V in a terminal) pastes it in the VM. **Copy from VM** and
**Paste to VM** in the console bar do the same by hand. The first paste asks the browser for
permission to read the clipboard.

It works through the QEMU guest agent, so the guest needs:

- `qemu-guest-agent` installed and running (W3BS OS 1.2.10 and later ship it; elsewhere
  `apt install qemu-guest-agent`, `dnf install qemu-guest-agent`, ...);
- a clipboard tool: `wl-clipboard` on Wayland, `xclip` on X11;
- somebody logged in to a desktop. Wayland desktops built on wlroots (Hyprland, Sway) work with
  nobody at the keyboard; GNOME and KDE on Wayland only let a focused window use the clipboard.

A VM that was started by hqvm 0.1.4 or older has no agent channel: stop it and start it again.
Without the agent, **Paste to VM** types the text as keystrokes instead (US ASCII only).
