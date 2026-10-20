import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'src', 'index.js');
function join(...p) { return resolve(...p); }

test('binary entry starts and prints help (the npm link path)', () => {
  const out = execFileSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.match(out, /show-my-work/);
  assert.match(out, /doctor/);
});

test('binary entry resolves cli relative to src (not CWD)', () => {
  // Run from a different working directory: the npm-linked bin scenario.
  const out = execFileSync(process.execPath, [BIN, 'doctor'], {
    encoding: 'utf8',
    cwd: '/',
  });
  assert.match(out, /node:/);
  assert.match(out, /browser:/);
  assert.match(out, /ocr:/);
});
