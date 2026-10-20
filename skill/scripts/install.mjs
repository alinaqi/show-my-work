#!/usr/bin/env node
// Skill helper: install the show-my-work CLI so the skill's commands resolve.
//
// Usage:   node scripts/install.mjs
//
// Runs `npm install && npm link` from the repository root so the
// `show-my-work` / `smw` binaries are on PATH, then prints the `doctor`
// report. Safe to re-run.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const run = (cmd, args, opts = {}) =>
  execFileAsync(cmd, args, { cwd: root, ...opts })
    .then(({ stdout }) => stdout.trim())
    .catch((err) => {
      console.error(`${cmd} ${args.join(' ')} failed: ${err.message}`);
      process.exit(1);
    });

console.log(`Installing show-my-work in ${root}`);
await run('npm', ['install']);
await run('npm', ['link']);

console.log('\nEnvironment check:');
const doctor = await run(process.execPath, ['src/cli.js', 'doctor']);
console.log(doctor);
console.log('\nDone. `show-my-work --help` for usage.');
