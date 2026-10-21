import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Run everything under test/ EXCEPT the node:test suites — those run via
    // `node --test` in scripts/run-tests.mjs so both runners gate npm test
    // without any file being loaded twice. The exclude patterns match the
    // node:test suites (they are re-derived there by content sniffing).
    include: ['test/**/*.test.{js,ts,mjs}'],
    exclude: [
      'node_modules/**',
      '.srooter/**',
      // node:test suites (run by node --test):
      'test/bin-entry.test.js',
      'test/config.test.js',
      'test/redact-review2.test.js',
      'test/publish-review2.test.js',
      'test/ai/**/*.test.js',
      'test/publish/github.test.js',
      'test/redact/stream.test.js',
      'test/redact/text-pii.test.js',
      'test/render/server.test.js',
    ],
    passWithNoTests: true,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
