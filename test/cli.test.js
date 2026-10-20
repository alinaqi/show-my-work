import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  runScreenshotWorkflow,
  runVideoWorkflow,
  runRenderWorkflow,
  buildProofMarkdown,
  writeProofMarkdown,
  PipelineError,
  STAGING_DIR,
} from '../src/pipeline.js';

const execFileAsync = promisify(execFile);
const ROOT = new URL('..', import.meta.url).pathname;

// ---------------------------------------------------------------------------
// P-010: CLI wiring + full workflow.
// Acceptance criteria:
//   * screenshot command: capture → local OCR redaction → report, no PII in
//     the sanitized artifact's report metadata
//   * video command refuses to publish unredacted recordings without the
//     explicit acknowledgement
//   * publish command builds markdown with LINKS ONLY and posts via gh only
//     when a repo/issue is given
//   * doctor exits 0 and reports the environment
// ---------------------------------------------------------------------------

let dir;
let fixture;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smw-cli-'));
  fixture = join(dir, 'fixture.html');
  writeFileSync(
    fixture,
    `<!doctype html><html><head><meta charset="utf-8"><title>proof fixture</title></head>
<body style="font-family:sans-serif;padding:40px">
  <h1>Checkout complete</h1>
  <p>Confirmation sent to john.doe@example.com</p>
  <p>Order reference 84120-A</p>
</body></html>`,
  );
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const browserAvailable = await import('../src/capture/browser.js')
  .then((m) => m.findChrome().then(() => true))
  .catch(() => false);

describe('runScreenshotWorkflow', () => {
  it.skipIf(!browserAvailable)('captures, redacts and returns a report entry', async () => {
    const outDir = join(dir, 'shot-out');
    const result = await runScreenshotWorkflow({ url: fixture, outDir, name: 'checkout' });

    expect(existsSync(result.artifactPath)).toBe(true);
    expect(result.artifactPath.endsWith('checkout.sanitized.png')).toBe(true);
    // The email on the page must have been found by OCR and redacted.
    if (result.ocrAvailable) {
      expect(result.redactions.length).toBeGreaterThanOrEqual(1);
      expect(result.redactions.some((r) => r.type === 'EMAIL')).toBe(true);
    }
    // Raw capture deleted by default.
    expect(result.rawPath).toBe(null);
    expect(existsSync(join(outDir, STAGING_DIR, 'checkout.png'))).toBe(false);
    // Report entry describes the sanitized artifact.
    expect(result.reportEntry.path).toBe('checkout.sanitized.png');
    expect(result.reportEntry.kind).toBe('image');
  }, 90_000);

  it('requires url and outDir', async () => {
    await expect(runScreenshotWorkflow({ url: '', outDir: dir })).rejects.toMatchObject({
      name: 'PipelineError',
      code: 'INVALID_URL',
    });
    await expect(runScreenshotWorkflow({ url: fixture, outDir: '' })).rejects.toMatchObject({ code: 'INVALID_OUT_DIR' });
  });
});

describe('runVideoWorkflow', () => {
  it('refuses unredacted video without the explicit acknowledgement', async () => {
    await expect(runVideoWorkflow({ url: fixture, outDir: dir })).rejects.toMatchObject({
      code: 'UNREDACTED_VIDEO',
      stage: 'redact',
    });
  });

  it('requires url and outDir', async () => {
    await expect(runVideoWorkflow({ url: '', outDir: dir, acknowledgeUnredactedVideo: true })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
    await expect(runVideoWorkflow({ url: fixture, outDir: '', acknowledgeUnredactedVideo: true })).rejects.toMatchObject({
      code: 'INVALID_OUT_DIR',
    });
  });
});

describe('runRenderWorkflow', () => {
  it('writes index.html linking the sanitized artifact', async () => {
    const outDir = join(dir, 'render-out');
    const { outputPath, artifacts } = await runRenderWorkflow({
      outDir,
      title: 'Proof report',
      summary: 'All PII redacted locally.',
      entries: [{ path: 'checkout.sanitized.png', kind: 'image', label: 'checkout' }],
      metadata: { redactions: '1' },
    });
    expect(existsSync(outputPath)).toBe(true);
    expect(artifacts[0].href).toBe('checkout.sanitized.png');
    const html = readFileSync(outputPath, 'utf8');
    expect(html).toContain('checkout.sanitized.png');
  });
});

describe('buildProofMarkdown + writeProofMarkdown', () => {
  it('builds link-only markdown from artifact entries', () => {
    const body = buildProofMarkdown({
      title: 'Proof',
      summary: 'Done.',
      baseUrl: 'https://proof.example.com/runs/42',
      entries: [
        { path: 'checkout.sanitized.png', kind: 'image', label: 'checkout' },
        { path: 'clips/demo.webm', kind: 'video', label: 'demo' },
      ],
    });
    expect(body).toContain('[checkout](https://proof.example.com/runs/42/checkout.sanitized.png)');
    expect(body).toContain('[demo](https://proof.example.com/runs/42/clips/demo.webm)');
    // Links only — never embeds.
    expect(body).not.toMatch(/!\[/);
    expect(body).not.toContain('data:');
  });

  it('rejects non-https base urls', () => {
    expect(() => buildProofMarkdown({ baseUrl: 'http://insecure.example.com', entries: [] })).toThrow(PipelineError);
    expect(() => buildProofMarkdown({ baseUrl: '', entries: [] })).toThrow(PipelineError);
  });

  it('writes the markdown next to the report', async () => {
    const body = buildProofMarkdown({
      baseUrl: 'https://proof.example.com/runs/42',
      entries: [{ path: 'a.sanitized.png', label: 'a' }],
    });
    const { outputPath } = await writeProofMarkdown({ outDir: join(dir, 'md-out'), body });
    expect(existsSync(outputPath)).toBe(true);
    expect(readFileSync(outputPath, 'utf8')).toBe(body);
  });
});

describe('CLI binary', () => {
  const run = async (args, opts = {}) => {
    try {
      const { stdout } = await execFileAsync(process.execPath, [join(ROOT, 'src', 'cli.js'), ...args], opts);
      return { stdout, failed: false };
    } catch (err) {
      // Non-zero exits arrive as thrown errors carrying stdout/stderr.
      if (err.stdout !== undefined || err.stderr !== undefined) {
        return { stdout: err.stdout ?? '', stderr: err.stderr ?? '', failed: true };
      }
      throw err;
    }
  };

  it('prints help with no arguments', async () => {
    const { stdout } = await run([]);
    expect(stdout).toContain('show-my-work');
    expect(stdout).toContain('screenshot');
    expect(stdout).toContain('publish');
  });

  it('doctor reports the environment and exits 0', async () => {
    const { stdout, failed } = await run(['doctor'], { timeout: 60_000 });
    expect(failed).toBe(false);
    expect(stdout).toMatch(/node:/);
    expect(stdout).toMatch(/browser:/);
    expect(stdout).toMatch(/ocr:/);
  }, 90_000);

  it('rejects unknown commands', async () => {
    const { failed, stderr } = await run(['bogus']);
    expect(failed).toBe(true);
    expect(stderr).toContain('unknown command');
  });

  it('screenshot requires --url', async () => {
    const { failed, stderr } = await run(['screenshot']);
    expect(failed).toBe(true);
    expect(stderr).toContain('--url is required');
  });

  it('video records WITHOUT the acknowledgement (local review allowed)', async () => {
    // The ack now gates PUBLISH, not record: recording for local review is safe.
    const outDir = join(dir, 'video-out');
    const { stdout, failed } = await run(
      ['video', '--url', 'https://example.com', '--out', outDir, '--duration-ms', '800'],
      { timeout: 60_000 },
    );
    expect(failed).toBe(false);
    expect(stdout).toContain('artifact:');
  }, 90_000);

  it('publish refuses unredacted videos without --ack-unredacted-video', async () => {
    // Stage a fake video in the artifact dir; publish must refuse it.
    const outDir = join(dir, 'publish-video');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'recording.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    const { failed, stderr } = await run(
      ['publish', '--dir', outDir, '--base-url', 'https://artifacts.example.com/runs/9'],
      { timeout: 30_000 },
    );
    expect(failed).toBe(true);
    expect(stderr).toContain('--ack-unredacted-video');

    // With the ack, the same publish proceeds past the video gate.
    const { failed: failed2, stdout } = await run([
      'publish', '--dir', outDir, '--base-url', 'https://artifacts.example.com/runs/9',
      '--ack-unredacted-video',
    ], { timeout: 30_000 });
    expect(failed2).toBe(false);
    expect(stdout).toContain('markdown:');
  }, 60_000);

  it('publish requires --base-url', async () => {
    const { failed, stderr } = await run(['publish']);
    expect(failed).toBe(true);
    expect(stderr).toContain('--base-url is required');
  });

  it.skipIf(!browserAvailable)('end-to-end: screenshot → report → markdown proof body', async () => {
    const outDir = join(dir, 'e2e-out');
    const { stdout } = await run(['screenshot', '--url', fixture, '--out', outDir, '--name', 'final', '--title', 'E2E proof'], {
      timeout: 120_000,
    });
    expect(stdout).toContain('report:');
    expect(existsSync(join(outDir, 'final.sanitized.png'))).toBe(true);
    expect(existsSync(join(outDir, 'index.html'))).toBe(true);
    // No raw capture left behind.
    expect(existsSync(join(outDir, STAGING_DIR, 'final.png'))).toBe(false);
    // The report references only the sanitized file.
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('final.sanitized.png');
    expect(html).not.toContain(`${STAGING_DIR}/final.png`);
  }, 150_000);
});
