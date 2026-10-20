import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderReport, renderReportHtml, escapeHtml, RenderError } from '../../src/render/html.js';

// ---------------------------------------------------------------------------
// P-008: HTML report renderer.
// Acceptance criteria:
// - renderReport({title, summary, artifacts, outputDir, ...}) writes a
//   self-contained <outputDir>/index.html
// - artifacts link to LOCAL sanitized files only (relative hrefs); raw image
//   bytes / base64 data: URIs are never embedded
// - all caller text is escaped against XSS
// - professional, usable, responsive layout: one <main>, one <h1>, accessible
//   labels, keyboard-visible focus, viewport meta
// ---------------------------------------------------------------------------

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smw-html-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const render = (overrides = {}) =>
  renderReport({
    outputDir: dir,
    title: 'Payment flow proof',
    summary: 'Checkout completes and the receipt page renders.',
    artifacts: [
      { path: 'shot-01.png', label: 'Checkout page', caption: 'After clicking Pay' },
      { path: 'clips/session.mp4', label: 'Session recording', description: 'Full checkout' },
    ],
    metadata: { status: 'passed', 'redaction count': '3' },
    generatedAt: '2026-10-20T18:00:00.000Z',
    ...overrides,
  });

describe('escapeHtml', () => {
  it('escapes all HTML special characters including quotes and backticks', () => {
    expect(escapeHtml(`<img src="x" onerror='a()' \`b\`>&amp`)).toBe(
      '&lt;img src=&quot;x&quot; onerror=&#39;a()&#39; &#96;b&#96;&gt;&amp;amp',
    );
  });

  it('returns an empty string for null/undefined', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('renderReport — filesystem behaviour', () => {
  it('writes index.html into outputDir and returns its absolute path', async () => {
    const { outputPath } = await render();
    expect(outputPath).toBe(resolve(dir, 'index.html'));
    expect(existsSync(outputPath)).toBe(true);
  });

  it('creates outputDir (including parents) when it does not exist yet', async () => {
    const nested = join(dir, 'dist', 'proof');
    await renderReport({ outputDir: nested, title: 't', artifacts: [] });
    expect(existsSync(join(nested, 'index.html'))).toBe(true);
  });

  it('returns the linked artifacts and the reasons dropped ones were dropped', async () => {
    const { artifacts, dropped } = await render({
      artifacts: [{ path: 'a.png' }, { path: 'a.png' }, { path: 'b.exe' }],
    });
    expect(artifacts).toEqual([
      { path: 'a.png', kind: 'image', href: 'a.png' },
    ]);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toContain('b.exe');
  });

  it('rejects a missing or empty outputDir with a RenderError', async () => {
    await expect(renderReport({})).rejects.toMatchObject({ name: 'RenderError', code: 'ERR_SHOW_MY_WORK_RENDER' });
    await expect(renderReport({ outputDir: '  ' })).rejects.toBeInstanceOf(RenderError);
  });

  it('the html string in the result matches the file on disk', async () => {
    const { html, outputPath } = await render();
    expect(readFileSync(outputPath, 'utf8')).toBe(html);
  });
});

describe('renderReport — self-contained, local-media-only report', () => {
  it('emits no external resource references (self-contained)', async () => {
    const { html } = await render();
    expect(html).not.toMatch(/\ssrc=["']?(https?:)?\/\//i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
    expect(html).not.toMatch(/@import|url\(\s*["']?https?:/i);
    expect(html).not.toMatch(/<script[\s>]/i);
  });

  it('never embeds raw media bytes: no data: URIs and no base64 blobs', async () => {
    const { html } = await render();
    expect(html).not.toMatch(/data:[a-z]+\/[a-z0-9.+-]+;base64/i);
    expect(html).not.toMatch(/data:image|data:video|data:application/i);
    // A base64 run of >= 100 chars anywhere in the page would be an embed.
    expect(html).not.toMatch(/[A-Za-z0-9+/]{100,}={0,2}/);
  });

  it('links screenshots and videos with relative hrefs pointing at local files', async () => {
    const { html, artifacts } = await render();
    expect(artifacts.map((a) => a.href)).toEqual(['shot-01.png', 'clips/session.mp4']);
    expect(html).toContain('<img src="shot-01.png"');
    expect(html).toContain('<video src="clips/session.mp4"');
    expect(html).toContain('href="shot-01.png"');
    expect(html).toContain('href="clips/session.mp4"');
  });

  it('hrefs are relative — no schemes, no protocol-relative, no leading slash', async () => {
    const { artifacts } = await render();
    for (const { href } of artifacts) {
      expect(href).not.toMatch(/^([a-z][a-z0-9+.-]*:)?\/\//i);
      expect(href).not.toMatch(/^[a-z][a-z0-9+.-]*:/i);
      expect(href.startsWith('/')).toBe(false);
    }
  });

  it('the written report can be served by the local artifact server layout (index.html)', async () => {
    const { outputPath } = await render();
    expect(dirname(outputPath)).toBe(resolve(dir));
    const st = statSync(outputPath);
    expect(st.isFile()).toBe(true);
    expect(st.size).toBeGreaterThan(500); // real document, not a stub
  });
});

describe('renderReport — artifact path sanitization', () => {
  const BAD_PATHS = [
    '../../etc/passwd.png',        // traversal outside outputDir
    '/etc/passwd.png',             // absolute path
    'file:///etc/passwd.png',      // file scheme
    'javascript:alert(1).png',     // scheme look-alike
    'https://evil.example/x.png',  // remote URL
    'http://evil.example/x.png',
    '//evil.example/x.png',        // protocol-relative URL
    'sub/../../escape.png',        // nested traversal
    'evil.exe',                    // disallowed extension
    'page.html',                   // never link HTML (sniffable document)
    'no-extension',                // no extension
    '.htaccess',                   // dotfile
    'C:\\Windows\\evil.png',       // windows drive letter
    '..\\..\\evil.png',            // windows traversal
  ];

  it.each(BAD_PATHS)('drops unsafe artifact path %s', async (badPath) => {
    const { html, artifacts, dropped } = await render({ artifacts: [{ path: badPath }] });
    expect(artifacts).toEqual([]);
    expect(dropped).toHaveLength(1);
    // The raw bad string must never appear as an href/src value.
    expect(html).not.toMatch(new RegExp(`(?:href|src)=["']${badPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`));
  });

  it('accepts nested relative media paths and URI-encodes them', async () => {
    const { artifacts, html } = await render({
      artifacts: [{ path: 'screens/redacted shot #1.png' }],
    });
    expect(artifacts).toEqual([
      { path: 'screens/redacted shot #1.png', kind: 'image', href: 'screens/redacted%20shot%20%231.png' },
    ]);
    expect(html).toContain('src="screens/redacted%20shot%20%231.png"');
  });

  it('accepts a plain string as an artifact (path shorthand)', async () => {
    const { artifacts } = await render({ artifacts: ['shot.png'] });
    expect(artifacts).toEqual([{ path: 'shot.png', kind: 'image', href: 'shot.png' }]);
  });

  it('dedupes artifacts that reference the same path', async () => {
    const { artifacts } = await render({ artifacts: [{ path: 'shot.png' }, { path: 'shot.png' }] });
    expect(artifacts).toEqual([{ path: 'shot.png', kind: 'image', href: 'shot.png' }]);
  });

  it('handles non-array artifacts without throwing', async () => {
    const { artifacts, html } = await render({ artifacts: 'shot.png' });
    expect(artifacts).toEqual([]);
    expect(html).toContain('No artifacts were provided');
  });
});

describe('renderReport — XSS escaping of caller text', () => {
  const XSS_TITLE = '<script>alert("title")</script>';
  const XSS_SUMMARY = `<img src=x onerror="alert('summary')"><svg onload=alert(1)>&`;
  const XSS_LABEL = '"><a href="jav&#x61;script:alert(1)">click</a><i>';
  const XSS_CAPTION = `';DROP TABLE;</p><script>alert('c')</script>`;
  const XSS_META_KEY = '"><b>k</b>';
  const XSS_META_VALUE = '<iframe src="javascript:alert(1)"></iframe>';

  it('escapes title and summary', async () => {
    const { html } = await render({ title: XSS_TITLE, summary: XSS_SUMMARY });
    expect(html).not.toContain('<script>');
    expect(html).not.toMatch(/<img src=x/i);
    expect(html).not.toMatch(/<svg onload/i);
    expect(html).not.toContain('alert("title")');
    expect(html).toContain('<title>&lt;script&gt;');
    expect(html).toContain('<h1>&lt;script&gt;');
  });

  it('escapes artifact label and caption text', async () => {
    const { html } = await render({
      artifacts: [{ path: 'a.png', label: XSS_LABEL, caption: XSS_CAPTION }],
    });
    expect(html).not.toContain('javascript:alert(1)');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<a href="javascript:');
    expect(html).not.toContain('DROP TABLE;</p>');
    // The escaped label still renders (visible, but inert).
    expect(html).toContain('&quot;&gt;&lt;a href=');
  });

  it('escapes metadata keys and values', async () => {
    const { html } = await render({
      metadata: { [XSS_META_KEY]: XSS_META_VALUE, empty: '', fine: 'ok' },
    });
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<b>k</b>');
    expect(html).toContain('&lt;iframe src=');
    // Empty values are skipped rather than rendering empty cells.
    expect(html).not.toContain('>empty<');
    expect(html).toContain('>fine<');
  });

  it('escapes an onerror payload smuggled through every text field at once', async () => {
    const payload = `" onerror="alert(1)`;
    const { html } = await render({
      title: payload,
      summary: payload,
      artifacts: [{ path: 'a.png', label: payload, caption: payload, description: payload }],
      metadata: { [payload]: payload },
    });
    // No attribute can be broken out of: the quotes are entity-encoded.
    expect(html).not.toMatch(/onerror=("|')?alert/i);
    expect(html.match(/&quot;/g).length).toBeGreaterThan(4);
  });

  it('renders a benign report with no double-escaping artifacts', async () => {
    const { html } = await render();
    expect(html).toContain('<h1>Payment flow proof</h1>');
    expect(html).toContain('Checkout completes and the receipt page renders.');
    expect(html).not.toContain('&amp;lt;');
  });
});

describe('renderReportHtml — structure, semantics and responsive layout', () => {
  it('is a complete HTML document with charset and viewport meta', () => {
    const html = renderReportHtml({ title: 'T' });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html.trim().endsWith('</html>')).toBe(true);
  });

  it('has exactly one <main> landmark (focusable) and one <h1>', () => {
    const html = renderReportHtml({ title: 'T', summary: 's' });
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html).toContain('<main id="main" tabindex="-1">');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    // Headings inside main do not skip levels.
    expect(html).toMatch(/<h2 id="summary-heading">/);
    expect(html).toMatch(/<h2 id="artifacts-heading">/);
  });

  it('provides a skip link to the main content', () => {
    const html = renderReportHtml({ title: 'T' });
    expect(html).toMatch(/<a class="skip-link" href="#main">[^<]+<\/a>/);
  });

  it('labels sections with aria-labelledby and ids that match', () => {
    const html = renderReportHtml({ title: 'T', summary: 's', metadata: { a: 'b' } });
    for (const id of ['summary-heading', 'metadata-heading', 'artifacts-heading']) {
      expect(html).toContain(`aria-labelledby="${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
  });

  it('gives every image an alt and every video controls + a describedby caption id', () => {
    const html = renderReportHtml({
      artifacts: [
        { path: 'a.png', label: 'Login screen' },
        { path: 'v.mp4' },
      ],
    });
    expect(html).toContain('alt="Login screen"');
    const video = html.match(/<video[^>]*>/)[0];
    expect(video).toContain('controls');
    expect(video).toMatch(/aria-describedby="artifact-2-caption"/);
    expect(html).toContain('id="artifact-2-caption"');
  });

  it('uses a descriptive lang, generator meta and noindex', () => {
    const html = renderReportHtml({ title: 'T' });
    expect(html).toContain('<meta name="generator" content="show-my-work">');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
  });

  it('includes responsive CSS: fluid grid, media queries, dark mode, focus styles', () => {
    const html = renderReportHtml({ title: 'T' });
    expect(html).toContain('grid-template-columns: repeat(auto-fill, minmax(min(24rem, 100%), 1fr))');
    expect(html).toMatch(/@media \(max-width: 30rem\)/);
    expect(html).toMatch(/@media \(prefers-color-scheme: dark\)/);
    expect(html).toMatch(/:focus-visible/);
    expect(html).toMatch(/@media \(prefers-reduced-motion/);
    // Images/videos scale down with their container.
    expect(html).toMatch(/img\s*{[^}]*width:\s*100%/);
    expect(html).toMatch(/video\s*{[^}]*width:\s*100%/);
  });

  it('renders an explicit empty state when no artifacts are given', () => {
    const html = renderReportHtml({ title: 'T', artifacts: [] });
    expect(html).toContain('No artifacts were provided for this report.');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<video');
  });

  it('defaults title and timestamp when they are missing or invalid', () => {
    const html = renderReportHtml({ title: '   ', generatedAt: 'not-a-date' });
    expect(html).toContain('<h1>Visual proof report</h1>');
    expect(html).toMatch(/generated \d{4}-\d{2}-\d{2}T/);
  });

  it('uses the caller-supplied ISO timestamp verbatim', () => {
    const html = renderReportHtml({ title: 'T', generatedAt: '2026-01-02T03:04:05Z' });
    expect(html).toContain('generated 2026-01-02T03:04:05Z');
  });

  it('caps and filters metadata to plain string pairs', () => {
    const entries = {};
    for (let i = 0; i < 60; i++) entries[`k${i}`] = String(i);
    const html = renderReportHtml({ title: 'T', metadata: entries });
    expect(html.match(/<li><span class="k">/g)).toHaveLength(50);
  });
});

describe('renderReport — output privacy sanity', () => {
  it('does not leak the absolute temp outputDir path into the page', async () => {
    const { html } = await render();
    expect(html).not.toContain(dir);
    expect(html).not.toContain(tmpdir());
  });

  it('renders relative artifact paths, not absolute ones', async () => {
    const { html } = await render({ artifacts: [{ path: 'deep/nested/shot.png' }] });
    expect(html).toContain('<code>deep/nested/shot.png</code>');
    expect(html).not.toMatch(/src="\/[^/]/);
  });
});

// Guard: this module must stay dependency-free (node builtins only) so the
// report renderer can run anywhere the CLI runs.
describe('module hygiene', () => {
  it('imports only node builtins', async () => {
    const src = readFileSync(fileURLToPath(new URL('../../src/render/html.js', import.meta.url)), 'utf8');
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const spec of imports) expect(spec.startsWith('node:')).toBe(true);
  });
});
