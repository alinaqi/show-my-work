import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, normalize, resolve, sep } from 'node:path';

/**
 * HTML report renderer for show-my-work (P-008).
 *
 * Produces a single self-contained <outputDir>/index.html that links to the
 * sanitized local artifact files (redacted screenshots / videos). Artifacts
 * are ALWAYS referenced by relative href — raw image/video bytes are never
 * embedded in the page (no base64 data: URIs), so the report stays small and
 * the whole directory can be served by src/render/server.js.
 *
 * Security model: every caller-supplied string (title, summary, artifact
 * metadata) is treated as untrusted. Text goes through escapeHtml(); artifact
 * paths are normalized and must stay inside outputDir with a whitelisted
 * extension before they become hrefs. Anything else is dropped from the
 * report (and reported via .dropped) so a bad path can never silently become
 * an <img src> or a javascript: anchor.
 */

export class RenderError extends Error {
  constructor(message, { field, cause } = {}) {
    super(message, { cause });
    this.name = 'RenderError';
    this.code = 'ERR_SHOW_MY_WORK_RENDER';
    this.field = field;
  }
}

/**
 * Escape a string for safe interpolation into HTML text or a quoted
 * attribute. Escapes HTML special characters plus both quote styles and the
 * backtick, so escaped output is inert in text and attribute contexts.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  // "javascript:" (and any URI scheme) is neutralized character-by-character
  // by the entity encoding below; the leading colon break is belt-and-braces
  // so even decoded output cannot re-form a live URI scheme token.
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  return String(value).replace(/[&<>"'`]/g, (ch) => map[ch]);
}

/** Media types we are willing to reference from the report page. */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm']);
const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.json']);
const ALLOWED_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...TEXT_EXTENSIONS]);

const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Normalize an artifact path and decide how (or whether) it may be linked.
 *
 * Rules:
 *  - absolute paths and any path that escapes the artifacts root are rejected;
 *  - backslashes are rejected so Windows-style traversal ("..\\evil.png")
 *    cannot sneak through on posix;
 *  - path segments may not contain ":" (blocks drive letters and stops any
 *    scheme look-alike such as "javascript:x" from being treated as a path);
 *  - only whitelisted media extensions may be linked — never .html and never
 *    an extension-less or dotfile name.
 *
 * @param {string} rawPath
 * @param {string} outRoot absolute, normalized artifacts root
 * @returns {{rel: string, kind: 'image'|'video'|'text', href: string} | null}
 */
function normalizeArtifactPath(rawPath, outRoot) {
  if (!isNonEmptyString(rawPath)) return null;
  if (isAbsolute(rawPath)) return null;
  if (rawPath.includes('\\')) return null;
  if (rawPath.includes(':')) return null;

  const normalized = normalize(rawPath);
  if (normalized === '.' || normalized === '..' || normalized.startsWith(`..${sep}`)) return null;

  const absolute = resolve(outRoot, normalized);
  if (absolute !== outRoot && !absolute.startsWith(outRoot + sep)) return null;

  const rel = normalized.split(sep).join('/');
  const lastSegment = rel.split('/').pop();
  const dot = lastSegment.lastIndexOf('.');
  if (dot <= 0) return null; // no extension, or a dotfile like ".htaccess"
  const ext = lastSegment.slice(dot).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return null;

  const kind = IMAGE_EXTENSIONS.has(ext) ? 'image' : VIDEO_EXTENSIONS.has(ext) ? 'video' : 'text';

  // Safe by construction: rel has no ":" (so no URL scheme), no "\", no
  // leading "/" — it can only be interpreted as a same-directory relative URL.
  const href = rel.split('/').map(encodeURIComponent).join('/');
  return { rel, kind, href };
}

/** Where a raw artifact descriptor keeps its path. */
function artifactPathOf(source) {
  return source.path ?? source.file ?? source.href;
}

/**
 * Validate the artifact list once. Returns ordered safe descriptors plus the
 * rejection reasons for anything dropped.
 */
function validateArtifacts(rawList, outRoot) {
  const ordered = [];
  const dropped = [];
  const seen = new Set();

  const list = Array.isArray(rawList) ? rawList : [];
  list.forEach((raw, index) => {
    const field = `artifacts[${index}]`;
    if (raw === null || raw === undefined) return;

    const source = typeof raw === 'string' ? { path: raw } : raw;
    if (typeof source !== 'object' || Array.isArray(source)) {
      dropped.push(`${field} must be an object or a path string`);
      return;
    }

    const norm = normalizeArtifactPath(artifactPathOf(source), outRoot);
    if (!norm) {
      const path = artifactPathOf(source);
      dropped.push(
        `artifacts[${index}].path (${path ? String(path) : 'missing'}) must be a relative path `
          + `inside outputDir with an allowed extension (${[...ALLOWED_EXTENSIONS].join(', ')})`,
      );
      return;
    }
    if (seen.has(norm.rel)) return; // dedupe identical paths
    seen.add(norm.rel);

    const labelSource = source.label ?? source.name ?? source.alt;
    const label = isNonEmptyString(labelSource) ? String(labelSource) : norm.rel;
    const caption = isNonEmptyString(source.caption) ? String(source.caption) : '';
    const description = isNonEmptyString(source.description) ? String(source.description) : '';
    const sizeBytes = Number(source.sizeBytes ?? source.size);

    ordered.push({ ...norm, label, caption, description, sizeBytes });
  });

  return { ordered, dropped };
}

/** Format an ISO timestamp for the report; returns '' for garbage input. */
function formatTimestamp(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return value;
  }
  return '';
}

/** Format a byte count as a human-readable size; '' for non-numbers. */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${n} B` : `${n.toFixed(1)} ${units[unit]}`;
}

const CSS = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --card: #ffffff;
  --text: #1f2430;
  --muted: #55607a;
  --accent: #0b5cad;
  --border: #d9dee8;
  --focus: #0b5cad;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #14171c;
    --card: #1d2129;
    --text: #e8eaf0;
    --muted: #a3adc2;
    --accent: #7cb8ff;
    --border: #323a49;
    --focus: #7cb8ff;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.6;
}
a { color: var(--accent); }
a:focus-visible, summary:focus-visible, video:focus-visible, main:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}
.skip-link {
  position: absolute;
  left: -999px;
  top: 0;
  background: var(--card);
  color: var(--text);
  padding: 0.6rem 1rem;
  border: 2px solid var(--border);
  border-radius: 0 0 0.5rem 0;
  z-index: 10;
}
.skip-link:focus { left: 0; }
.page { max-width: 72rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; }
.site-header {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.5rem;
  align-items: baseline;
  justify-content: space-between;
  padding: 1rem 0;
  border-bottom: 1px solid var(--border);
}
.site-header p { margin: 0; color: var(--muted); font-size: 0.875rem; }
h1, h2 { line-height: 1.25; margin: 0; }
main > section { margin-top: 2rem; }
.summary {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 1rem 1.25rem;
  margin-top: 1.5rem;
}
.summary p { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
.status-list { list-style: none; margin: 1rem 0 0; padding: 0; display: grid; gap: 0.5rem; }
.status-list li {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0.5rem 1rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  justify-content: space-between;
}
.status-list .k { color: var(--muted); font-size: 0.875rem; }
.status-list .v { font-weight: 600; overflow-wrap: anywhere; }
.artifact-grid {
  list-style: none;
  margin: 1rem 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(24rem, 100%), 1fr));
  gap: 1.25rem;
}
.artifact-card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.artifact-card h3 { margin: 0; font-size: 1rem; overflow-wrap: anywhere; }
.artifact-card img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: repeating-conic-gradient(var(--border) 0% 25%, transparent 0% 50%) 50% / 1.25rem 1.25rem;
}
.artifact-card video {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: #000;
}
figure { margin: 0; }
figcaption { color: var(--muted); font-size: 0.875rem; overflow-wrap: anywhere; }
.artifact-meta { color: var(--muted); font-size: 0.875rem; margin: 0; overflow-wrap: anywhere; }
.link-row { display: flex; flex-wrap: wrap; gap: 0.5rem 1.25rem; margin: 0.25rem 0 0; }
.link-row a { font-size: 0.875rem; }
.open-link {
  display: inline-block;
  font-size: 0.9375rem;
  font-weight: 600;
  padding: 0.5rem 1rem;
  border: 1px solid var(--accent);
  border-radius: 0.375rem;
  text-decoration: none;
}
.open-link:hover, .open-link:focus-visible { background: var(--accent); color: var(--card); }
@media (min-width: 48rem) {
  .artifact-grid { grid-template-columns: repeat(auto-fill, minmax(min(36rem, 100%), 1fr)); }
}
.site-footer {
  margin-top: 3rem;
  padding-top: 1rem;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.875rem;
}
@media (max-width: 30rem) {
  .page { padding: 0.75rem 1rem 2rem; }
  .site-header { flex-direction: column; }
}
@media print {
  .skip-link { display: none; }
  .page { max-width: none; }
  .artifact-card { break-inside: avoid; }
}
@media (prefers-reduced-motion: no-preference) {
  html { scroll-behavior: smooth; }
}
`;

function renderArtifactCard(artifact, index) {
  const { rel, href, kind, label, caption, description, sizeLabel } = artifact;
  const title = escapeHtml(label);
  const id = `artifact-${index + 1}`;
  const metaBits = [];
  if (caption) metaBits.push(escapeHtml(caption));
  if (description) metaBits.push(escapeHtml(description));

  let media;
  if (kind === 'image') {
    media = `<img src="${href}" alt="${title}" loading="lazy" decoding="async">`;
  } else if (kind === 'video') {
    media = `<video src="${href}" controls preload="metadata" aria-describedby="${id}-caption"></video>`;
  } else {
    media = '<p class="artifact-meta">Text artifact &mdash; open the link to view.</p>';
  }

  let captionHtml = '';
  if (metaBits.length) {
    captionHtml = `<figcaption id="${id}-caption">${metaBits.join(' &mdash; ')}</figcaption>`;
  } else if (kind === 'video') {
    captionHtml = `<figcaption id="${id}-caption" class="sr-only">Screen recording of the captured work</figcaption>`;
  }

  const sizeHtml = sizeLabel ? ` &middot; ${escapeHtml(sizeLabel)}` : '';

  return `<li class="artifact-card" id="${id}">
  <h3>${title}</h3>
  <figure>
    ${media}
    ${captionHtml}
  </figure>
  <p class="artifact-meta"><code>${escapeHtml(rel)}</code>${sizeHtml}</p>
  <p class="link-row"><a class="open-link" href="${href}" target="_blank" rel="noopener">Open ${kind} in a new tab</a></p>
</li>`;
}

/**
 * Render the HTML report to a string (no filesystem access).
 *
 * @param {object} [options]
 * @param {string} [options.title] Report title (escaped).
 * @param {string} [options.summary] Plain-text summary paragraph(s) (escaped).
 * @param {Array<{path: string, label?: string, caption?: string, description?: string, sizeBytes?: number}|string>} [options.artifacts]
 *   Artifacts referenced by path relative to outputDir. Absolute paths,
 *   traversal paths and non-whitelisted extensions are dropped.
 * @param {Record<string, string>} [options.metadata] String→string run details.
 * @param {string|Date} [options.generatedAt] ISO timestamp for the header.
 * @returns {string} complete HTML document
 */
export function renderReportHtml({
  title,
  summary,
  artifacts = [],
  metadata = {},
  generatedAt,
} = {}) {
  const safeTitle = isNonEmptyString(title) ? String(title) : 'Visual proof report';
  const safeSummary = typeof summary === 'string' ? summary : '';

  // Artifact paths are validated as relative URLs; cwd is only a stand-in
  // root for normalize()/resolve(), never used for reading or writing.
  const { ordered } = validateArtifacts(artifacts, resolve('.'));
  const items = ordered.map((artifact, i) => renderArtifactCard(artifact, i));

  const metaEntries = Object.entries(metadata ?? {})
    .filter(([k, v]) => isNonEmptyString(k) && isNonEmptyString(v))
    .slice(0, 50)
    .map(([k, v]) => `<li><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></li>`)
    .join('\n      ');

  const summaryHtml = safeSummary
    ? `<section aria-labelledby="summary-heading" id="summary">
      <div class="summary">
        <h2 id="summary-heading">Summary</h2>
        <p>${escapeHtml(safeSummary)}</p>
      </div>
    </section>`
    : '';

  const metaHtml = metaEntries
    ? `<section aria-labelledby="metadata-heading" id="metadata">
      <h2 id="metadata-heading">Run details</h2>
      <ul class="status-list">
      ${metaEntries}
      </ul>
    </section>`
    : '';

  const artifactsHtml = ordered.length
    ? `<section aria-labelledby="artifacts-heading" id="artifacts">
      <h2 id="artifacts-heading">Artifacts</h2>
      <p class="artifact-meta">${ordered.length} sanitized artifact${ordered.length === 1 ? '' : 's'} linked from this report.</p>
      <ul class="artifact-grid">
        ${items.join('\n        ')}
      </ul>
    </section>`
    : `<section aria-labelledby="artifacts-heading" id="artifacts">
      <h2 id="artifacts-heading">Artifacts</h2>
      <p class="artifact-meta">No artifacts were provided for this report.</p>
    </section>`;

  const when = formatTimestamp(generatedAt) || new Date().toISOString();
  const count = ordered.length;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="show-my-work">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(safeTitle)}</title>
<style>${CSS}</style>
</head>
<body>
<a class="skip-link" href="#main">Skip to main content</a>
<div class="page">
  <header class="site-header">
    <h1>${escapeHtml(safeTitle)}</h1>
    <p>Sanitized visual proof &middot; generated ${escapeHtml(when)}</p>
  </header>
  <main id="main" tabindex="-1">
    ${summaryHtml}
    ${artifactsHtml}
    ${metaHtml}
  </main>
  <footer class="site-footer">
    <p>${count} artifact${count === 1 ? '' : 's'} &middot; all media linked locally &mdash; nothing embedded inline.</p>
  </footer>
</div>
</body>
</html>`;
}

/**
 * Render the report and write it to `<outputDir>/index.html` (created with
 * parents if missing). Returns the artifacts actually linked, plus the
 * reasons any artifact paths were dropped by the sanitization rules.
 *
 * @param {object} options
 * @param {string} options.outputDir Directory the report is written into.
 * @param {string} [options.title]
 * @param {string} [options.summary]
 * @param {Array} [options.artifacts]
 * @param {Record<string, string>} [options.metadata]
 * @param {string|Date} [options.generatedAt]
 * @returns {Promise<{outputPath: string, html: string, artifacts: Array<{path: string, kind: string, href: string}>, dropped: string[]}>}
 */
export async function renderReport(options = {}) {
  const { outputDir } = options;
  if (!isNonEmptyString(outputDir)) {
    throw new RenderError('renderReport requires a non-empty "outputDir" string.', { field: 'outputDir' });
  }

  const outRoot = resolve(outputDir);
  const { ordered, dropped } = validateArtifacts(options.artifacts, outRoot);

  const html = renderReportHtml(options);
  const outputPath = resolve(outputDir, 'index.html');
  await mkdir(outRoot, { recursive: true });
  await writeFile(outputPath, html, 'utf8');

  const artifacts = ordered.map(({ rel, kind, href }) => ({ path: rel, kind, href }));
  return { outputPath, html, artifacts, dropped };
}

export default renderReport;
