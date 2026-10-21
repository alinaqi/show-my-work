// Unified test runner: runs the node:test suites AND the vitest suites,
// failing if either fails. Node:test files are discovered by content (they
// import node:test), so a new node:test file is picked up automatically and
// can never be silently skipped. vitest excludes the same set by glob so no
// file is loaded twice.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const TEST_ROOT = join(process.cwd(), 'test');

/** Recursively collect .test.js/.ts/.mjs files under test/. */
function collectTestFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectTestFiles(full));
    } else if (/\.test\.(js|ts|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** True when the file imports node:test (a node:test suite). */
function isNodeTestFile(path) {
  const head = readFileSync(path, 'utf8').split('\n').slice(0, 40).join('\n');
  return /from\s+['"]node:test['"]/.test(head) || /require\(['"]node:test['"]\)/.test(head);
}

const allFiles = collectTestFiles(TEST_ROOT);
const nodeTestFiles = allFiles.filter(isNodeTestFile).map((f) => relative(process.cwd(), f));

if (nodeTestFiles.length === 0) {
  console.error('No node:test files found — discovery is broken.');
  process.exit(1);
}

console.log(`node:test files (${nodeTestFiles.length}):\n  ${nodeTestFiles.join('\n  ')}`);

function run(cmd, args, label) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', shell: false });
  if (res.status !== 0) {
    console.error(`\n${label} FAILED (exit ${res.status})`);
    process.exit(res.status ?? 1);
  }
  console.log(`\n${label} passed`);
}

// 1. node:test suites
run(process.execPath, ['--test', ...nodeTestFiles], 'node:test');

// 2. vitest suites (vitest.config.ts excludes the node:test set by glob)
run('npx', ['vitest', 'run'], 'vitest');

console.log('\nAll suites passed.');
