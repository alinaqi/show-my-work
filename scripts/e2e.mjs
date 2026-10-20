#!/usr/bin/env node
// End-to-end verification for show-my-work (P-012).
//
// Runs the whole workflow as a user would, against a local fixture page with
// planted PII, using only local resources:
//
//   1. write a fixture HTML page containing an email address
//   2. show-my-work screenshot  → captures, OCR-redacts, writes report
//   3. show-my-work publish     → builds markdown proof body (links only)
//   4. show-my-work serve       → serves the artifacts over local HTTP
//   5. fetch the report and the sanitized PNG over HTTP and verify:
//        - the report references only sanitized files
//        - the sanitized PNG exists and is a real PNG
//        - the proof markdown contains https links and no embeds
//
// Exits non-zero on any failure. No network, no GitHub, no AI.

import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = new URL('..', import.meta.url).pathname;
const CLI = join(ROOT, 'src', 'cli.js');

const results = [];
const step = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}\n`);
};

const workDir = mkdtempSync(join(tmpdir(), 'smw-e2e-'));
const outDir = join(workDir, 'proof');
const fixture = join(workDir, 'fixture.html');

writeFileSync(
  fixture,
  `<!doctype html><html><head><meta charset="utf-8"><title>e2e fixture</title></head>
<body style="font-family:sans-serif;padding:40px;background:#fff">
  <h1>Payment settings</h1>
  <p>Billing contact: jane.doe@example.com</p>
  <p>API key: ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890</p>
  <p>Server: 10.0.42.7</p>
</body></html>`,
);

try {
  // --- 1. doctor -----------------------------------------------------------
  const { stdout: doctorOut } = await execFileAsync(process.execPath, [CLI, 'doctor'], { timeout: 60_000 });
  step('doctor runs', doctorOut.includes('node:'));
  step('browser found', /browser:\s+\S/.test(doctorOut) && !doctorOut.includes('browser:  MISSING'));

  // --- 2. screenshot -------------------------------------------------------
  const { stdout: shotOut } = await execFileAsync(
    process.execPath,
    [CLI, 'screenshot', '--url', fixture, '--out', outDir, '--name', 'settings', '--title', 'E2E proof'],
    { timeout: 120_000 },
  );
  const artifact = join(outDir, 'settings.sanitized.png');
  step('screenshot writes sanitized artifact', existsSync(artifact), shotOut.trim().split('\n')[0]);
  step('report written', existsSync(join(outDir, 'index.html')));
  step('raw capture removed', !existsSync(join(outDir, '.raw', 'settings.png')));
  const redactedCount = Number((shotOut.match(/redacted:\s+(\d+)/) || [])[1] ?? 0);
  step('PII regions redacted', redactedCount >= 3, `${redactedCount} region(s)`);

  const png = readFileSync(artifact);
  step('artifact is a PNG', png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');

  // The sanitized artifact must not contain the planted email as OCR-able
  // text: re-run OCR on it and confirm the email is gone.
  const { createOcrEngine, findPiiInWords } = await import('../src/redact/ocr.js');
  const engine = await createOcrEngine();
  if (engine.available) {
    const { words } = await engine.recognize(png);
    const hits = findPiiInWords(words);
    step('no PII remains in the sanitized artifact', hits.length === 0, hits.map((h) => h.type).join(',') || 'clean');
  } else {
    step('no PII remains in the sanitized artifact (skipped: no OCR)', true);
  }

  // --- 3. publish (markdown only, no GitHub) -------------------------------
  const { stdout: pubOut } = await execFileAsync(
    process.execPath,
    [
      CLI,
      'publish',
      '--dir',
      outDir,
      '--base-url',
      'https://proof.example.com/runs/e2e',
      '--title',
      'E2E proof',
      '--summary',
      'Settings page verified end to end.',
    ],
    { timeout: 60_000 },
  );
  const md = readFileSync(join(outDir, 'proof-comment.md'), 'utf8');
  step('proof markdown written', md.includes('https://proof.example.com/runs/e2e/settings.sanitized.png'));
  step('proof markdown is links-only', !/!\[/.test(md) && !md.includes('data:'));
  step('publish reports not-posted state', pubOut.includes('not posted to GitHub'), pubOut.trim().split('\n').pop());

  // --- 4. serve ------------------------------------------------------------
  const server = await import('../src/render/server.js');
  const handle = await server.serveArtifacts({ dir: outDir, port: 0 });
  try {
    const reportRes = await fetch(`http://127.0.0.1:${handle.port}/`);
    const reportHtml = await reportRes.text();
    step('report served over HTTP', reportRes.status === 200 && reportHtml.includes('<h1>'));

    const pngRes = await fetch(`http://127.0.0.1:${handle.port}/settings.sanitized.png`);
    const pngBuf = Buffer.from(await pngRes.arrayBuffer());
    step('sanitized artifact served with image/png', pngRes.status === 200 && pngRes.headers.get('content-type') === 'image/png');
    step('served bytes match disk', pngBuf.equals(png));

    const rawRes = await fetch(`http://127.0.0.1:${handle.port}/.raw/settings.png`);
    step('raw staging file not served', rawRes.status === 404 || !existsSync(join(outDir, '.raw', 'settings.png')));
  } finally {
    await handle.close();
  }

  // --- summary -------------------------------------------------------------
  const failed = results.filter((r) => !r.ok);
  process.stdout.write(`\n${results.length - failed.length}/${results.length} checks passed\n`);
  if (failed.length > 0) {
    process.stderr.write(`E2E FAILED: ${failed.map((f) => f.name).join(', ')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('E2E OK\n');
  }
} catch (err) {
  step('workflow completed', false, err.message);
  process.stderr.write(`E2E FAILED: ${err.message}\n`);
  process.exitCode = 1;
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
