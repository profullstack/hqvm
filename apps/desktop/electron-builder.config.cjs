// The app version follows the root package (@profullstack/hqvm): one version for CLI, API and desktop.
const path = require('node:path');
const root = require(path.resolve(process.env.HQVM_ROOT || path.join(__dirname, '..', '..'), 'package.json'));

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.profullstack.hqvm',
  productName: 'hqvm',
  copyright: 'Copyright Profullstack, Inc.',
  extraMetadata: { version: root.version },
  directories: { output: 'release', buildResources: 'build' },
  // The asar holds only the Electron shell. The server and CLI live outside it, in extraResources,
  // because the CLI shim has to run them as plain files with ELECTRON_RUN_AS_NODE.
  files: ['src/**/*', 'build/icon.png', 'package.json'],
  extraResources: [
    // from '.', not 'cli': electron-builder always drops a node_modules that sits at the root of "from".
    { from: '.', to: '.', filter: ['cli/**/*', '!**/*.d.ts', '!**/*.map', '!**/.bin/**'] },
    { from: 'build/hqvm', to: 'bin/hqvm' },
    { from: 'build/hqvm-cli.cjs', to: 'bin/hqvm-cli.cjs' },
  ],
  protocols: [{ name: 'hqvm', schemes: ['hqvm'] }], // hqvm://console/<vm>, hqvm://new
  asar: true,
  npmRebuild: false, // no native modules
  publish: null, // CI attaches the files to the GitHub release itself
  artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  linux: {
    // "hqvm" on PATH is the command line tool, so the GUI binary gets its own name.
    executableName: 'hqvm-desktop',
    target: ['AppImage', 'deb'],
    category: 'System',
    icon: 'build/icons',
    syncDesktopName: true,
    synopsis: 'QEMU VM manager',
    description: 'QEMU VM manager with a desktop app, CLI, TUI, MCP server and HTTP API. ISO boot, snapshots, port forwards and a console.',
    maintainer: 'Profullstack, Inc. <hello@profullstack.com>',
    desktop: { entry: { Name: 'hqvm', Comment: 'QEMU VM manager', Keywords: 'qemu;kvm;vm;virtual machine;', StartupWMClass: 'hqvm-desktop' } },
  },
  deb: {
    afterInstall: 'build/after-install.sh',
    afterRemove: 'build/after-remove.sh',
    // QEMU is recommended, not required: the app can also manage a remote hqvm server.
    recommends: ['qemu-system-x86', 'qemu-utils', 'ovmf'],
  },
  mac: {
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }],
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.png',
    // No Developer ID yet, so not notarized: ad-hoc signed ("-") because Apple Silicon refuses to run
    // unsigned code at all. First launch still needs right-click > Open (or xattr -cr /Applications/hqvm.app).
    identity: '-',
    hardenedRuntime: false,
    notarize: false,
  },
};
