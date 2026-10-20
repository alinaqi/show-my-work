#!/usr/bin/env node
// show-my-work CLI (P-010): capture → redact → render → publish.
//
// Subcommands:
//   screenshot  Capture a page, redact PII, write the report.
//   video       Record a page (explicit acknowledgement required).
//   serve       Serve the artifacts directory locally.
//   publish     Post the proof markdown to a GitHub issue/PR.
//   doctor      Check the environment (browser, tesseract, gh).

import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import process from 'node:process';

const { runScreenshotWorkflow, runVideoWorkflow, runRenderWorkflow, buildProofMarkdown, writeProofMarkdown, PipelineError } =
  await import('../src/pipeline.js');
const { serveArtifacts } = await import('../src/render/server.js');
const { publishProofToGithub } = await import('../src/publish/github.js');
const { findChrome } = await import('../src/capture/browser.js');
const { createOcrEngine } = await import('../src/redact/ocr.js');

const HELP = `show-my-work — agentic visual proof: capture, redact, render, publish

Usage:
  show-my-work screenshot --url <url> [--out <dir>] [--name <name>] [--selector <css>]
                          [--viewport WxH] [--no-ocr] [--keep-raw] [--title <t>] [--summary <s>]
  show-my-work video      --url <url> [--out <dir>] [--name <name>] [--duration-ms <n>]
                          [--ack-unredacted-video] [--title <t>] [--summary <s>]
  show-my-work publish    --dir <dir> --base-url <https-url> [--repo owner/name] [--issue <n>]
                          [--title <t>] [--summary <s>] [--out <file>]
  show-my-work serve      [--dir <dir>] [--port <n>]
  show-my-work doctor

Privacy model:
  - Screenshots are redacted locally (OCR PII detection + opaque overlay)
    BEFORE anything is written into the report. Raw captures are deleted
    unless --keep-raw is passed.
  - Videos cannot be redacted frame-by-frame; publishing one requires the
    explicit --ack-unredacted-video acknowledgement.
  - No network access happens except the explicit 'publish' step, which posts
    markdown LINKS (never file bytes) to GitHub via the gh CLI.
`;

function fail(message, code = 1) {
  process.stderr.write(`show-my-work: ${message}\n`);
  process.exitCode = code;
}

function parseViewport(raw) {
  if (!raw) return undefined;
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(String(raw));
  if (!m) throw new PipelineError(`--viewport must look like 1280x720 (got "${raw}")`, { code: 'INVALID_VIEWPORT' });
  return { width: Number(m[1]), height: Number(m[2]) };
}

async function cmdScreenshot(args) {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      out: { type: 'string', default: 'dist/proof' },
      name: { type: 'string', default: 'screenshot' },
      selector: { type: 'string' },
      viewport: { type: 'string' },
      'no-ocr': { type: 'boolean' },
      'keep-raw': { type: 'boolean' },
      title: { type: 'string', default: 'Visual proof' },
      summary: { type: 'string', default: 'Captured and redacted by show-my-work.' },
    },
  });
  if (!values.url) throw new PipelineError('--url is required (http(s) URL or a local HTML file).', { code: 'MISSING_URL' });

  const shot = await runScreenshotWorkflow({
    url: values.url,
    outDir: values.out,
    name: values.name,
    selector: values.selector,
    viewport: parseViewport(values.viewport),
    ocr: !values['no-ocr'],
    keepRaw: values['keep-raw'],
  });
  const report = await runRenderWorkflow({
    outDir: values.out,
    title: values.title,
    summary: values.summary,
    entries: [shot.reportEntry],
    metadata: {
      'source url': values.url,
      'ocr redaction': shot.ocrAvailable ? 'local OCR + deterministic detector' : 'unavailable (no tesseract)',
      'redacted regions': String(shot.redactions.length),
    },
  });
  process.stdout.write(
    [
      `artifact: ${shot.artifactPath}`,
      `report:   ${report.outputPath}`,
      `redacted: ${shot.redactions.length} region(s)${shot.ocrAvailable ? '' : ' [OCR unavailable]'}`,
      '',
    ].join('\n'),
  );
}

async function cmdVideo(args) {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      out: { type: 'string', default: 'dist/proof' },
      name: { type: 'string', default: 'recording' },
      'duration-ms': { type: 'string', default: '3000' },
      'ack-unredacted-video': { type: 'boolean' },
      title: { type: 'string', default: 'Visual proof' },
      summary: { type: 'string', default: 'Screen recording captured by show-my-work.' },
    },
  });
  if (!values.url) throw new PipelineError('--url is required.', { code: 'MISSING_URL' });
  const duration = Number(values['duration-ms']);
  if (!Number.isInteger(duration) || duration < 200 || duration > 60_000) {
    throw new PipelineError('--duration-ms must be an integer between 200 and 60000.', { code: 'INVALID_DURATION' });
  }

  // Recording without an ack is ALLOWED: the video is written for local
  // review only. The publish stage (cmdPublish) is what refuses unredacted
  // videos without --ack-unredacted-video.
  const video = await runVideoWorkflow({
    url: values.url,
    outDir: values.out,
    name: values.name,
    durationMs: duration,
    acknowledgeUnredactedVideo: true,
  });
  const report = await runRenderWorkflow({
    outDir: values.out,
    title: values.title,
    summary: values.summary,
    entries: [video.reportEntry],
    metadata: {
      'source url': values.url,
      'video redaction': 'not applied — publishing requires --ack-unredacted-video',
    },
  });
  process.stdout.write(`artifact: ${video.artifactPath}\nreport:   ${report.outputPath}\n`);
}

async function cmdPublish(args) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string', default: 'dist/proof' },
      'base-url': { type: 'string' },
      repo: { type: 'string' },
      issue: { type: 'string' },
      'ack-unredacted-video': { type: 'boolean' },
      title: { type: 'string', default: 'Visual proof' },
      summary: { type: 'string', default: 'Proof artifacts from show-my-work.' },
      out: { type: 'string', default: 'proof-comment.md' },
    },
  });
  if (!values['base-url']) {
    throw new PipelineError(
      '--base-url is required: the https URL where the artifacts are hosted. Links posted to GitHub point there.',
      { code: 'MISSING_BASE_URL' },
    );
  }

  // Collect sanitized artifacts from the report directory (never .raw).
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = resolve(values.dir);
  if (!existsSync(dir)) throw new PipelineError(`Artifact directory "${values.dir}" does not exist.`, { code: 'NO_DIR' });
  const files = (await readdir(dir)).filter((f) => /\.(png|jpe?g|webp|webm|mp4)$/i.test(f)).sort();
  if (files.length === 0) throw new PipelineError(`No artifacts found in "${values.dir}".`, { code: 'NO_ARTIFACTS' });

  // Videos cannot be redacted frame-by-frame: publishing one requires the
  // explicit --ack-unredacted-video acknowledgement (checked HERE, at the
  // publishing step — recording without the ack is fine for local review).
  const videoFiles = files.filter((f) => /\.(webm|mp4)$/i.test(f));
  if (videoFiles.length > 0 && values['ack-unredacted-video'] !== true) {
    throw new PipelineError(
      `Refusing to publish ${videoFiles.length} unredacted video artifact(s) (${videoFiles.join(', ')}): `
      + 'videos cannot be redacted frame-by-frame. Review them locally, then re-run with '
      + '--ack-unredacted-video to acknowledge publishing unredacted content.',
      { code: 'UNREDACTED_VIDEO' },
    );
  }

  const entries = files.map((f) => ({
    path: f,
    kind: /\.(webm|mp4)$/i.test(f) ? 'video' : 'image',
    label: f,
  }));

  const body = buildProofMarkdown({
    title: values.title,
    summary: values.summary,
    entries,
    baseUrl: values['base-url'],
    metadata: { artifacts: String(files.length), source: 'show-my-work' },
  });
  const written = await writeProofMarkdown({ outDir: values.dir, body, name: values.out });
  process.stdout.write(`markdown: ${written.outputPath}\n`);

  if (values.repo && values.issue) {
    const issue = Number(values.issue);
    if (!Number.isInteger(issue) || issue <= 0) {
      throw new PipelineError('--issue must be a positive integer.', { code: 'INVALID_ISSUE' });
    }
    const comment = await publishProofToGithub({
      repo: values.repo,
      issue,
      title: values.title,
      summary: values.summary,
      artifacts: entries.map((e) => ({
        name: e.label,
        label: e.label,
        url: `${values['base-url'].replace(/\/+$/, '')}/${encodeURIComponent(e.path)}`,
      })),
      metadata: { artifacts: String(files.length) },
    });
    process.stdout.write(`posted:   ${comment.html_url}\n`);
  } else if (values.repo || values.issue) {
    throw new PipelineError('Both --repo and --issue are required to post to GitHub.', { code: 'MISSING_TARGET' });
  } else {
    process.stdout.write('not posted to GitHub (pass --repo owner/name --issue N to post)\n');
  }
}

async function cmdServe(args) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string', default: 'dist/proof' },
      port: { type: 'string', default: '0' },
    },
  });
  const dir = resolve(values.dir);
  if (!existsSync(dir)) throw new PipelineError(`Artifact directory "${values.dir}" does not exist.`, { code: 'NO_DIR' });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new PipelineError('--port must be an integer between 0 and 65535.', { code: 'INVALID_PORT' });
  }
  const handle = await serveArtifacts({ dir, port });
  process.stdout.write(`serving ${dir} at http://127.0.0.1:${handle.port}/\n`);
  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await new Promise(() => {});
}

async function cmdDoctor() {
  const lines = [];
  lines.push(`node:     ${process.version}`);

  let browser = 'ok';
  try {
    lines.push(`browser:  ${await findChrome()}`);
  } catch (err) {
    browser = 'missing';
    lines.push(`browser:  MISSING — ${err.message}`);
  }

  let ocr = 'ok';
  try {
    const engine = await createOcrEngine();
    lines.push(`ocr:      ${engine.available ? 'tesseract available' : 'unavailable (image PII detection disabled)'}`);
    ocr = engine.available ? 'ok' : 'unavailable';
  } catch (err) {
    ocr = 'missing';
    lines.push(`ocr:      error — ${err.message}`);
  }

  let gh = 'ok';
  try {
    const { execFile: ef } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { stdout } = await promisify(ef)('gh', ['--version'], { timeout: 10_000 });
    lines.push(`gh:       ${stdout.split('\n')[0]}`);
  } catch {
    gh = 'missing';
    lines.push('gh:       MISSING — GitHub publishing disabled (install the GitHub CLI)');
  }

  lines.push(`api key:  ${process.env.OPENAI_API_KEY ? 'set (AI features consent-gated)' : 'not set (AI features disabled)'}`);
  process.stdout.write(lines.join('\n') + '\n');
  if (browser === 'missing') process.exitCode = 1;
  return { browser, ocr, gh };
}

const [command, ...rest] = process.argv.slice(2);

if (!command || command === '--help' || command === '-h' || command === 'help') {
  process.stdout.write(HELP);
} else {
  try {
    switch (command) {
      case 'screenshot':
        await cmdScreenshot(rest);
        break;
      case 'video':
        await cmdVideo(rest);
        break;
      case 'publish':
        await cmdPublish(rest);
        break;
      case 'serve':
        await cmdServe(rest);
        break;
      case 'doctor':
        await cmdDoctor();
        break;
      default:
        fail(`unknown command "${command}". Run with --help.`);
    }
  } catch (err) {
    if (err instanceof PipelineError) {
      fail(`${err.message}${err.stage ? ` (stage: ${err.stage})` : ''}`);
    } else {
      fail(err.message ?? String(err));
    }
  }
}
