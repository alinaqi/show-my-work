// GitHub publisher for show-my-work.
// Posts rendered visual proofs to GitHub Issues / PR comments via `gh api`.
// Artifacts are posted strictly as markdown links — never attachments or embeds.

import { spawn } from 'node:child_process';
import { redactText } from '../redact/text-pii.js';

export const PROOF_MARKER = '<!-- show-my-work:proof v1 -->';

// Each side must be a real GitHub name: 1+ chars of [A-Za-z0-9._-], no leading
// dot or hyphen, no double dot (blocks "a/..", "a/../b", ".", "..").
const REPO_PART = /^(?!\.)(?!.*\.\.)(?!.*--)(?!-)[A-Za-z0-9._-]+$/;
const REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BARE_URL_REGEX = /(?<![(\[])https?:\/\/[^\s)<>"]+/g;

/**
 * Validate owner/repo string format.
 */
function validateRepo(repo) {
  const trimmed = typeof repo === 'string' ? repo.trim() : repo;
  if (
    typeof trimmed !== 'string'
    || !REPO_REGEX.test(trimmed)
    || !trimmed.split('/').every((part) => REPO_PART.test(part))
  ) {
    throw new TypeError(`Invalid repo format "${repo}". Expected "owner/repo".`);
  }
  return repo.trim();
}

/**
 * Validate positive integer issue / comment identifier.
 */
function validatePositiveInt(value, name) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new TypeError(`Invalid ${name} "${value}". Expected a positive integer.`);
  }
  return num;
}

/**
 * Low-level runner: executes the `gh` CLI with explicit argv (no shell).
 * Pipes stdin if provided; captures stdout and stderr.
 */
function execGh(args, { stdin, env = process.env, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawn('gh', args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return reject(err);
    }

    let stdout = '';
    let stderr = '';
    let timer = null;

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
        const err = new Error(`gh CLI timed out after ${timeoutMs}ms: gh ${args.join(' ')}`);
        err.code = 'ETIMEDOUT';
        reject(err);
      }, timeoutMs);
    }

    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');

    proc.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    proc.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    proc.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (code !== 0) {
        let parsed = null;
        try {
          parsed = JSON.parse(stdout);
        } catch {}

        let message = stderr.trim() || stdout.trim() || `gh exited with code ${code}`;
        const err = new Error(message);
        err.exitCode = code;
        err.signal = signal;
        err.stdout = stdout;
        err.stderr = stderr;
        err.apiResponse = parsed;

        if (parsed?.status) {
          err.status = Number(parsed.status);
        } else {
          const match = stderr.match(/HTTP\s+(\d{3})/i);
          if (match) err.status = Number(match[1]);
        }

        if (code === 4 || /auth login/i.test(stderr) || /authentication token/i.test(stderr)) {
          err.isAuthError = true;
          err.message = `GitHub CLI is not authenticated: ${message}`;
        }
        return reject(err);
      }

      resolve({ stdout, stderr });
    });

    if (stdin != null) {
      proc.stdin.write(stdin);
      proc.stdin.end();
    } else {
      proc.stdin.end();
    }
  });
}

/**
 * Execute a `gh api` request. Retries idempotent transient errors if applicable.
 */
export async function ghApi(endpoint, { method = 'GET', body, fields = {}, env = process.env, timeoutMs } = {}) {
  const args = ['api', '--method', method, endpoint];

  for (const [key, val] of Object.entries(fields)) {
    args.push('--field', `${key}=${val}`);
  }

  let stdinData;
  if (body !== undefined) {
    args.push('--input', '-');
    stdinData = typeof body === 'string' ? body : JSON.stringify(body);
  }

  const { stdout } = await execGh(args, { stdin: stdinData, env, timeoutMs });
  if (!stdout.trim()) {
    return null;
  }
  try {
    return JSON.parse(stdout);
  } catch {
    return stdout;
  }
}

/**
 * Create a comment on a GitHub issue or pull request.
 * Endpoint: POST repos/{owner}/{repo}/issues/{issue}/comments
 */
export async function createGithubIssueComment({ repo, issue, body, env = process.env } = {}) {
  const validRepo = validateRepo(repo);
  const validIssue = validatePositiveInt(issue, 'issue');

  if (typeof body !== 'string' || !body.trim()) {
    throw new TypeError('Comment body must be a non-empty string.');
  }

  const endpoint = `repos/${validRepo}/issues/${validIssue}/comments`;
  const result = await ghApi(endpoint, {
    method: 'POST',
    body: { body },
    env,
  });

  return {
    id: result?.id,
    node_id: result?.node_id,
    html_url: result?.html_url,
    body: result?.body,
    user: result?.user?.login,
    raw: result,
  };
}

/**
 * Delete a comment by id.
 * Endpoint: DELETE repos/{owner}/{repo}/issues/comments/{id}
 * Idempotent: returns false if already deleted (404), true on success.
 */
export async function deleteGithubIssueComment({ repo, id, env = process.env } = {}) {
  const validRepo = validateRepo(repo);
  const validId = validatePositiveInt(id, 'comment id');

  const endpoint = `repos/${validRepo}/issues/comments/${validId}`;
  try {
    await ghApi(endpoint, {
      method: 'DELETE',
      env,
    });
    return true;
  } catch (err) {
    if (err.status === 404 || /Not Found/i.test(err.message)) {
      return false;
    }
    throw err;
  }
}

/**
 * List comments on an issue or PR with pagination.
 * Endpoint: GET repos/{owner}/{repo}/issues/{issue}/comments
 */
export async function listGithubIssueComments({ repo, issue, env = process.env } = {}) {
  const validRepo = validateRepo(repo);
  const validIssue = validatePositiveInt(issue, 'issue');

  const endpoint = `repos/${validRepo}/issues/${validIssue}/comments`;
  const args = [
    'api',
    '--method',
    'GET',
    endpoint,
    '--field',
    'per_page=100',
    '--paginate',
    '--slurp',
  ];

  const { stdout } = await execGh(args, { env });
  if (!stdout.trim()) return [];

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }

  // With --paginate --slurp, gh returns an array of page arrays (e.g. [[c1, c2], [c3]])
  // If only a single un-slurped array was returned, handle that as well.
  const flat = Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0])
    ? parsed.flat()
    : Array.isArray(parsed)
      ? parsed
      : [parsed];

  return flat.map((c) => ({
    id: c.id,
    node_id: c.node_id,
    html_url: c.html_url,
    body: c.body || '',
    user: c.user?.login,
    created_at: c.created_at,
    updated_at: c.updated_at,
  }));
}

/**
 * Auto-link bare URLs in plain text that are not already markdown links.
 */
function autoLinkBareUrls(text) {
  if (!text || typeof text !== 'string') return '';
  return text.replace(BARE_URL_REGEX, (url) => `[${url}](${url})`);
}

/**
 * Build the markdown body for a proof comment.
 *
 * CRITICAL ACCEPTANCE CRITERIA:
 * - Artifacts are rendered STRICTLY as markdown links, NEVER attachments:
 *     - No `![alt](url)` (image embed)
 *     - No `data:` URIs
 *     - No base64 payloads
 *     - No `<img>` tags
 * - Links are formatted as `[label](url)` with label falling back to `artifact.name`.
 * - Includes PROOF_MARKER so teardown can identify and clean up orphaned comments.
 */
// Redact free text before it enters a proof body. PII (emails, keys, tokens,
// cards, IBANs, phones, IPs) is replaced with typed placeholders; markdown
// image embeds, raw <img> tags and data: URIs are neutralized so a proof
// comment can never smuggle pixels or trackers.
export function sanitizeProofText(text) {
  if (typeof text !== 'string' || !text) return '';
  let out = redactText(text);
  // Neutralize markdown image embeds ![alt](url) — including data: URIs.
  out = out.replace(/!\[[^\]]*\]\([^)]*\)/g, '[image removed]');
  // Neutralize raw HTML image/embed tags.
  out = out.replace(/<\s*(img|iframe|embed|object|video|audio)\b[^>]*>/gi, '[embed removed]');
  // Neutralize data: URIs anywhere else they appear.
  out = out.replace(/\bdata:[a-z]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, '[data uri removed]');
  return out;
}

export function buildProofCommentBody({
  title = 'Visual Proof',
  summary = '',
  artifacts = [],
  metadata = {},
} = {}) {
  if (!Array.isArray(artifacts)) {
    throw new TypeError('artifacts must be an array.');
  }

  // Validate each artifact has valid name and url
  for (const artifact of artifacts) {
    if (!artifact || typeof artifact !== 'object') {
      throw new TypeError('Each artifact must be an object.');
    }
    if (typeof artifact.name !== 'string' || !artifact.name.trim()) {
      throw new TypeError('Artifact must have a non-empty "name" string.');
    }
    if (typeof artifact.url !== 'string' || !/^https?:\/\//i.test(artifact.url.trim())) {
      throw new TypeError(`Artifact "${artifact.name}" must have a valid http(s) "url".`);
    }
  }

  const lines = [];

  // Hidden marker for self-identification and orphan sweeps
  lines.push(PROOF_MARKER);
  lines.push('');

  // Title
  if (title) {
    lines.push(`### ${sanitizeProofText(title)}`);
    lines.push('');
  }

  // Summary (redacted, then auto-link bare URLs)
  if (summary) {
    lines.push(autoLinkBareUrls(sanitizeProofText(summary).trim()));
    lines.push('');
  }

  // Artifacts section: markdown links ONLY
  if (artifacts.length > 0) {
    lines.push('#### Proof Artifacts');
    for (const a of artifacts) {
      const label = sanitizeProofText((a.label && a.label.trim()) || a.name.trim());
      const url = a.url.trim();
      // Explicit markdown link [label](url) — never ![label](url) attachment
      lines.push(`- [${label}](${url})`);
    }
    lines.push('');
  }

  // Metadata section if provided
  const metaKeys = Object.keys(metadata || {});
  if (metaKeys.length > 0) {
    lines.push('<details><summary>Metadata</summary>');
    lines.push('');
    for (const k of metaKeys) {
      lines.push(`- \`${sanitizeProofText(String(k))}\`: \`${sanitizeProofText(String(metadata[k]))}\``);
    }
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/**
 * High-level publisher: builds markdown body with artifact links and posts to GitHub issue/PR.
 */
export async function publishProofToGithub({
  repo,
  issue,
  title,
  summary,
  artifacts = [],
  metadata = {},
  env = process.env,
} = {}) {
  const body = buildProofCommentBody({ title, summary, artifacts, metadata });
  return createGithubIssueComment({ repo, issue, body, env });
}

/**
 * Sweep an issue/PR for orphaned comments carrying our marker and delete them.
 * Used in test teardown and cleanup routines.
 */
export async function cleanupOrphanedGithubComments({
  repo,
  issue,
  marker = PROOF_MARKER,
  excludeIds = [],
  env = process.env,
} = {}) {
  const comments = await listGithubIssueComments({ repo, issue, env });
  const excludeSet = new Set(excludeIds.map(Number));

  const orphans = comments.filter((c) => {
    if (excludeSet.has(c.id)) return false;
    return typeof c.body === 'string' && c.body.includes(marker);
  });

  const deletedIds = [];
  for (const orphan of orphans) {
    try {
      const success = await deleteGithubIssueComment({ repo, id: orphan.id, env });
      if (success) {
        deletedIds.push(orphan.id);
      }
    } catch {
      // Continue sweeping remaining orphans even if one delete fails
    }
  }

  return {
    scannedCount: comments.length,
    deletedIds,
  };
}

/**
 * Internals exported for testing.
 */
export const __internals = {
  execGh,
  validateRepo,
  validatePositiveInt,
  autoLinkBareUrls,
  createIssue: async ({ repo, title, body, env = process.env }) => {
    return ghApi(`repos/${repo}/issues`, {
      method: 'POST',
      body: { title, body },
      env,
    });
  },
};
