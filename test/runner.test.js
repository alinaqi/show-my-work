import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';
import picomatch from 'picomatch';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = join(root, '.srooter', 'tmp');
const temporary = [];

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(files, { nodeExit = 0, vitestExit = 0 } = {}) {
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'runner-'));
  temporary.push(dir);
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'test'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'scripts', 'run-tests.mjs'), readFileSync(join(root, 'scripts', 'run-tests.mjs')));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, 'test', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const shim = join(dir, 'bin', 'npx');
  writeFileSync(shim, '#!/bin/sh\nprintf "vitest %s\\n" "$*" >> "$RUNNER_LOG"\nexit "$VITEST_EXIT"\n');
  chmodSync(shim, 0o755);
  const result = spawnSync(process.execPath, ['scripts/run-tests.mjs'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      RUNNER_LOG: join(dir, 'calls.log'),
      VITEST_EXIT: String(vitestExit),
      NODE_EXIT: String(nodeExit),
    },
  });
  const calls = existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8') : '';
  return { result, calls };
}

const nodeSuite = (name) => `import { test } from 'node:test';
import { appendFileSync } from 'node:fs';
test('fixture', () => {
  appendFileSync(process.env.RUNNER_LOG, 'node ${name}\\n');
  if (process.env.NODE_EXIT !== '0') throw new Error('node fixture failed');
});\n`;

function testFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? testFiles(path) : /\.test\.(js|ts|mjs)$/.test(entry.name) ? [path] : [];
  });
}

describe('unified test runner', () => {
  it('discovers nested node:test suites and runs them before vitest exactly once', () => {
    const { result, calls } = fixture({
      'first.test.js': nodeSuite('first'),
      'nested/second.test.mjs': nodeSuite('second'),
      'vitest.test.ts': 'export {};',
      'ignored.js': nodeSuite('ignored'),
    });
    expect(result.status, result.stderr).toBe(0);
    const lines = calls.trim().split('\n');
    expect(lines.slice(0, -1).sort()).toEqual(['node first', 'node second']);
    expect(lines.at(-1)).toBe('vitest vitest run');
    expect(result.stdout).toContain('All suites passed.');
    expect(result.stdout).toContain('test/nested/second.test.mjs');
    expect(result.stdout).not.toContain('test/ignored.js');
  });

  it('fails fast on a node:test failure without running vitest', () => {
    const { result, calls } = fixture({ 'broken.test.js': nodeSuite('broken') }, { nodeExit: 1 });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('node:test FAILED');
    expect(result.stdout).not.toContain('All suites passed.');
    expect(calls.trim()).toBe('node broken');
  });

  it('fails when vitest fails, even after node:test passes', () => {
    const { result, calls } = fixture({ 'ok.test.js': nodeSuite('ok') }, { vitestExit: 7 });
    expect(result.status).toBe(7);
    expect(result.stderr).toContain('vitest FAILED');
    expect(result.stdout).not.toContain('All suites passed.');
    expect(calls.trim().split('\n')).toEqual(['node ok', 'vitest vitest run']);
  });

  it('refuses to pass if no node:test suites are discovered', () => {
    const { result, calls } = fixture({ 'vitest.test.js': "import { test } from 'vitest';" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('No node:test files found');
    expect(calls).toBe('');
  });
});

describe('vitest exclusions', () => {
  it('exclude exactly the node:test suites, not vitest suites or this contract test', async () => {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, join(root, 'vitest.config.ts'));
    expect(loaded).not.toBeNull();
    const { include, exclude } = loaded.config.test;
    const included = picomatch(include);
    const excluded = picomatch(exclude);
    const paths = testFiles(join(root, 'test')).map((file) => relative(root, file).replaceAll('\\', '/'));
    const nodeFiles = paths.filter((path) => /(?:from\s+['"]node:test['"]|require\(['"]node:test['"]\))/.test(
      readFileSync(join(root, path), 'utf8').split('\n').slice(0, 40).join('\n'),
    ));
    expect(nodeFiles.length).toBeGreaterThan(0);
    expect(paths).toContain('test/runner.test.js');
    for (const path of paths) {
      expect(included(path), `${path} should be covered by vitest's include glob`).toBe(true);
      expect(excluded(path), `${path} must belong to exactly one runner`).toBe(nodeFiles.includes(path));
    }
  });
});
