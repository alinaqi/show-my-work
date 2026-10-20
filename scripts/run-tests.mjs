// Unified test runner: runs the vitest suites AND the node:test suites,
// failing if either fails. CI runs this via `npm test`.
import { spawnSync } from 'node:child_process';

const nodeTestFiles = [
  'test/bin-entry.test.js',
  'test/redact-review2.test.js',
  'test/publish-review2.test.js',
  'test/ai/client.test.js',
  'test/publish/github.test.js',
  'test/redact/stream.test.js',
  'test/redact/text-pii.test.js',
  'test/render/server.test.js',
];

function run(cmd, args, label) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', shell: false });
  if (res.status !== 0) {
    console.error(`\n${label} FAILED (exit ${res.status})`);
    process.exit(res.status ?? 1);
  }
  console.log(`\n${label} passed`);
}

// 1. vitest suites (CLI, capture, plugin, skill, agents-md, image, html)
run('npx', ['vitest', 'run'], 'vitest');

// 2. node:test suites (config, text-pii, stream, ai, publish, server, review2)
run(process.execPath, ['--test', ...nodeTestFiles], 'node:test');

console.log('\nAll suites passed.');
