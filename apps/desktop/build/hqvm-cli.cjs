// Entry point for the bundled hqvm CLI when it runs on the app's own Node (ELECTRON_RUN_AS_NODE=1).
// commander sees process.versions.electron and assumes a packaged Electron app, where user arguments
// start at argv[1]; here they start at argv[2], as in plain Node. defaultApp is how commander tells
// the two apart. Without this, `hqvm ls` fails with "unknown command '<path>/cli.js'".
process.defaultApp = true;
const path = require('node:path');
const { pathToFileURL } = require('node:url');
import(pathToFileURL(path.join(__dirname, '..', 'cli', 'dist', 'cli.js')).href);
