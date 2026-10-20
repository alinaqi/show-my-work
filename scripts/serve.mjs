#!/usr/bin/env node
// Serve the generated proof artifacts locally.
//
//   node scripts/serve.mjs [dir] [--port N]
//
// Defaults to the configured publish dir (dist/proof). Binds 127.0.0.1 only:
// the viewer is for the local machine, never exposed to the network.

import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { serveArtifacts } from '../src/render/server.js';

const args = process.argv.slice(2);
const portFlag = args.indexOf('--port');
const port = portFlag !== -1 ? Number(args[portFlag + 1]) : 0;
const dirArg = args.filter((a, i) => a !== '--port' && i !== portFlag + 1)[0];

const candidates = [
  dirArg,
  process.env.SHOW_MY_WORK_PUBLISH_DIR,
  'dist/proof',
].filter(Boolean);

const dir = candidates.map((d) => resolve(d)).find((d) => existsSync(d));
if (!dir) {
  console.error(`No artifact directory found. Tried: ${candidates.join(', ')}`);
  console.error('Run a capture first, or pass a directory: node scripts/serve.mjs <dir>');
  process.exit(1);
}

const handle = await serveArtifacts({ dir, port });
console.log(`show-my-work artifact server`);
console.log(`  dir:  ${dir}`);
console.log(`  url:  http://127.0.0.1:${handle.port}/`);

const shutdown = async () => {
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
