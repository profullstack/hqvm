#!/bin/sh
# hqvm installer: curl -fsSL https://hqvm.pwa.pit.world/install.sh | sh
# Installs the @profullstack/hqvm npm package (CLI, TUI, MCP, API and PWA in one binary).
set -eu

say() { printf '%s\n' "$*"; }
die() { printf 'hqvm install: %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "Node.js 20 or newer is required (https://nodejs.org). Install it, then run this again."
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 20 ] || die "Node.js 20 or newer is required, found $(node -v)."
command -v npm >/dev/null 2>&1 || die "npm is required (it ships with Node.js)."

say "Installing @profullstack/hqvm ..."
if npm install -g @profullstack/hqvm >/dev/null 2>&1; then
  :
else
  # No write access to the global prefix: install under ~/.local instead of asking for sudo.
  say "Global npm prefix is not writable; installing under ~/.local"
  npm install -g --prefix "$HOME/.local" @profullstack/hqvm >/dev/null
  case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) say "Add this to your shell profile:  export PATH=\"\$HOME/.local/bin:\$PATH\""; PATH="$HOME/.local/bin:$PATH";; esac
fi
command -v hqvm >/dev/null 2>&1 || die "installed, but hqvm is not on PATH. Open a new shell and run: hqvm host"

say "Installed hqvm $(hqvm --version)"
if ! command -v qemu-system-x86_64 >/dev/null 2>&1; then
  say ""
  say "QEMU is not installed yet. Install it with one of:"
  say "  Debian/Ubuntu:  sudo apt install qemu-system-x86 qemu-utils ovmf"
  say "  Fedora:         sudo dnf install qemu-kvm qemu-img edk2-ovmf"
  say "  Arch:           sudo pacman -S qemu-base edk2-ovmf"
  say "  macOS:          brew install qemu"
fi
if [ "$(uname -s)" = Linux ] && [ -e /dev/kvm ] && ! [ -w /dev/kvm ]; then
  say ""
  say "For full speed, give yourself KVM access, then log out and in:"
  say "  sudo usermod -aG kvm $(id -un)"
fi
say ""
say "Next:"
say "  hqvm create demo --iso alpine --start    # download a 64 MB ISO and boot it"
say "  hqvm                                     # terminal dashboard"
say "  hqvm serve                               # web app with a console at http://127.0.0.1:7780"
