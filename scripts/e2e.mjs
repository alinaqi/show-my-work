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

// Realistic fixture: an env-style secret block (the way a .env or CI
// settings page would show it) plus a table of contact/service rows. Every
// planted value below must be redacted from the sanitized artifact.
const STRIPE_LIVE_KEY = ['sk_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join('');
const PLANTED_SECRETS = [
  'jane.doe@example.com',
  'billing@example.com',
  'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890',
  'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
  'hunter22secure',
  ['sk_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join(''),
  '10.0.42.7',
  '10.0.42.8',
];
const PLANTED_FRAGMENTS = ['jane.doe', 'ghp_', 'wJalr', 'hunter22', 'sk_live', '10.0.42'];

writeFileSync(
  fixture,
  `<!doctype html><html><head><meta charset="utf-8"><title>e2e fixture</title></head>
<body style="font-family:sans-serif;padding:40px;background:#fff">
  <h1>Production deployment settings</h1>

  <h2>Environment</h2>
  <pre style="font-family:ui-monospace,monospace;font-size:16px">AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY
GITHUB_TOKEN=ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890
DATABASE_PASSWORD=hunter22secure
STRIPE_API_KEY=${STRIPE_LIVE_KEY}</pre>

  <h2>Team contacts</h2>
  <table border="1" cellspacing="0" cellpadding="8">
    <thead><tr><th>Contact</th><th>Email</th><th>Server</th></tr></thead>
    <tbody>
      <tr><td>Billing</td><td>jane.doe@example.com</td><td>10.0.42.7</td></tr>
      <tr><td>Support</td><td>billing@example.com</td><td>10.0.42.8</td></tr>
    </tbody>
  </table>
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
  step('PII regions redacted', redactedCount >= PLANTED_SECRETS.length, `${redactedCount} region(s)`);

  const png = readFileSync(artifact);
  step('artifact is a PNG', png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');

  // The sanitized artifact must not contain the planted email as OCR-able
  // text: re-run OCR on it and confirm the email is gone.
  const { createOcrEngine, findPiiInWords } = await import('../src/redact/ocr.js');
  const engine = await createOcrEngine();
  if (engine.available) {
    const { words, text } = await engine.recognize(png);
    const hits = findPiiInWords(words);
    const leaked = PLANTED_SECRETS.filter((s) => text.includes(s));
    const leakedFragments = PLANTED_FRAGMENTS.filter((s) => text.includes(s));
    step('no PII remains in the sanitized artifact', hits.length === 0, hits.map((h) => h.type).join(',') || 'clean');
    step('planted env/table secrets absent from sanitized OCR text', leaked.length === 0, leaked.join(', ') || 'clean');
    step('planted secret fragments absent from sanitized OCR text', leakedFragments.length === 0, leakedFragments.join(', ') || 'clean');
  } else {
    step('no PII remains in the sanitized artifact (skipped: no OCR)', true);
    step('planted env/table secrets absent from sanitized OCR text (skipped: no OCR)', true);
    step('planted secret fragments absent from sanitized OCR text (skipped: no OCR)', true);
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
