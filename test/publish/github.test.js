import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createGithubIssueComment,
  deleteGithubIssueComment,
  listGithubIssueComments,
  publishProofToGithub,
  cleanupOrphanedGithubComments,
  buildProofCommentBody,
  PROOF_MARKER,
  __internals,
} from '../../src/publish/github.js';

// ---------------------------------------------------------------------------
// P-009 GitHub publisher: gh api comments/issues; markdown body with auto-posted links
// Acceptance criteria:
//  - gh api call to real authenticated repo creates comment with body containing markdown link
//  - comment body contains artifact as link not attachment
//  - orphaned comments cleaned up in test teardown
// Test cases:
//  - mocked gh: correct endpoint + body
//  - real gh e2e: comment created then deleted
// ---------------------------------------------------------------------------

const FAKE_BIN = mkdtempSync(join(tmpdir(), 'smw-gh-bin-'));
// The fake must be CommonJS. Node resolves shebang scripts via realpath and
// the nearest package.json "type" field — under this repo that is
// "type": "module", which would break `require()` in the fake. An extension-
// less launcher that requires an explicit .cjs file is immune to that.
const GH_SCRIPT = join(FAKE_BIN, 'gh');
const GH_IMPL = join(FAKE_BIN, 'gh-impl.cjs');
const RESPONSES_FILE = join(FAKE_BIN, 'responses.json');

// Reusable fake `gh` executable on PATH
function setupFakeGh(responses) {
  writeFileSync(RESPONSES_FILE, JSON.stringify(responses));
  // Implementation in .cjs so `require` always works; the extensionless
  // `gh` on PATH just loads it.
  writeFileSync(
    GH_IMPL,
    `const fs = require('node:fs');
const logFile = process.env.SMW_GH_LOG;
const rawStdin = fs.readFileSync(0, 'utf8');
const argv = process.argv.slice(2);
if (logFile) {
  fs.appendFileSync(logFile, JSON.stringify({ argv, stdin: rawStdin }) + '\\n');
}
const responsesFile = process.env.SMW_GH_RESPONSES || ${JSON.stringify(RESPONSES_FILE)};
const canned = JSON.parse(fs.readFileSync(responsesFile, 'utf8'));

// Route by endpoint or matching pattern
const routeKey = argv.join(' ');
let match = canned[routeKey];
if (!match) {
  // Try endpoint matching (e.g. repos/o/r/issues/7/comments)
  for (const [pattern, resp] of Object.entries(canned)) {
    if (pattern !== 'default' && (routeKey.includes(pattern) || pattern === '*')) {
      match = resp;
      break;
    }
  }
}
match = match || canned.default;

if (!match) {
  console.error('fake gh: no route match for:', routeKey);
  process.exit(7);
}

if (match.stderr) process.stderr.write(match.stderr);
if (match.stdout != null) process.stdout.write(match.stdout);
process.exit(match.code ?? 0);
`,
  );
  writeFileSync(GH_SCRIPT, `#!/usr/bin/env node\nimport(${JSON.stringify(GH_IMPL)});\n`);
  chmodSync(GH_SCRIPT, 0o755);
}

let baseEnv;
let logFile;

function calls() {
  try {
    const raw = readFileSync(logFile, 'utf8').trim();
    if (!raw) return [];
    return raw.split('\n').map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

beforeEach(() => {
  logFile = join(FAKE_BIN, `log-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`);
  baseEnv = {
    ...process.env,
    PATH: `${FAKE_BIN}:${process.env.PATH}`,
    SMW_GH_LOG: logFile,
    SMW_GH_RESPONSES: RESPONSES_FILE,
  };
});

afterEach(() => {
  try {
    rmSync(logFile, { force: true });
  } catch {}
});

// ---------------------------------------------------------------------------
// 1. Mocked gh: correct endpoint + body
// ---------------------------------------------------------------------------

describe('mocked gh: createGithubIssueComment', () => {
  test('invokes gh api --method POST repos/{repo}/issues/{n}/comments with JSON body', async () => {
    setupFakeGh({
      default: {
        stdout: JSON.stringify({
          id: 12345,
          node_id: 'IC_kwDOU4h7',
          html_url: 'https://github.com/org/repo/issues/42#issuecomment-12345',
          body: 'Hello from show-my-work',
          user: { login: 'agent' },
        }),
      },
    });

    const res = await createGithubIssueComment({
      repo: 'org/repo',
      issue: 42,
      body: 'Hello from show-my-work',
      env: baseEnv,
    });

    assert.equal(res.id, 12345);
    assert.equal(res.html_url, 'https://github.com/org/repo/issues/42#issuecomment-12345');

    const recorded = calls();
    assert.equal(recorded.length, 1);
    const [call] = recorded;
    assert.deepEqual(call.argv, [
      'api',
      '--method',
      'POST',
      'repos/org/repo/issues/42/comments',
      '--input',
      '-',
    ]);
    assert.deepEqual(JSON.parse(call.stdin), { body: 'Hello from show-my-work' });
  });

  test('rejects missing or malformed repo, issue, or body without spawning gh', async () => {
    setupFakeGh({ default: { stdout: '{}' } });

    await assert.rejects(
      createGithubIssueComment({ repo: 'invalid', issue: 1, body: 'hi', env: baseEnv }),
      /repo/,
    );
    // Repo strings that could escape the repo scope in a URL path.
    for (const bad of ['a/..', 'a/../b', '..', './x', '-lead/x', 'a/-lead', 'a//b', 'a/', '/b']) {
      await assert.rejects(
        createGithubIssueComment({ repo: bad, issue: 1, body: 'hi', env: baseEnv }),
        /Invalid repo format/,
        `${bad} must be rejected`,
      );
    }
    await assert.rejects(
      createGithubIssueComment({ repo: 'org/repo', issue: 0, body: 'hi', env: baseEnv }),
      /issue/,
    );
    await assert.rejects(
      createGithubIssueComment({ repo: 'org/repo', issue: -5, body: 'hi', env: baseEnv }),
      /issue/,
    );
    await assert.rejects(
      createGithubIssueComment({ repo: 'org/repo', issue: 1, body: '', env: baseEnv }),
      /body/,
    );
    await assert.rejects(
      createGithubIssueComment({ repo: 'org/repo', issue: 1, body: 123, env: baseEnv }),
      /body/,
    );

    assert.equal(calls().length, 0);
  });

  test('surfaces gh API errors as structured Error instances', async () => {
    setupFakeGh({
      default: {
        code: 1,
        stdout: JSON.stringify({ message: 'Not Found', status: '404' }),
        stderr: 'gh: Not Found (HTTP 404)\n',
      },
    });

    await assert.rejects(
      createGithubIssueComment({ repo: 'org/repo', issue: 99, body: 'x', env: baseEnv }),
      (err) => {
        assert.match(err.message, /Not Found|404/);
        assert.equal(err.status, 404);
        assert.equal(err.exitCode, 1);
        return true;
      },
    );
  });

  test('unauthenticated gh exit (code 4) is reported with auth guidance', async () => {
    setupFakeGh({
      default: {
        code: 4,
        stdout: '',
        stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
      },
    });

    await assert.rejects(
      createGithubIssueComment({ repo: 'org/repo', issue: 1, body: 'x', env: baseEnv }),
      (err) => {
        assert.match(err.message, /auth/i);
        assert.equal(err.exitCode, 4);
        return true;
      },
    );
  });
});

describe('mocked gh: deleteGithubIssueComment', () => {
  test('invokes gh api --method DELETE repos/{repo}/issues/comments/{id}', async () => {
    setupFakeGh({
      default: {
        code: 0,
        stdout: '',
      },
    });

    const res = await deleteGithubIssueComment({
      repo: 'org/repo',
      id: 98765,
      env: baseEnv,
    });
    assert.equal(res, true);

    const recorded = calls();
    assert.equal(recorded.length, 1);
    const [call] = recorded;
    assert.deepEqual(call.argv, [
      'api',
      '--method',
      'DELETE',
      'repos/org/repo/issues/comments/98765',
    ]);
  });

  test('delete is idempotent on 404 (already gone)', async () => {
    setupFakeGh({
      default: {
        code: 1,
        stdout: JSON.stringify({ message: 'Not Found', status: '404' }),
        stderr: 'gh: Not Found (HTTP 404)\n',
      },
    });

    // Deleting an already-deleted comment should resolve to false, not throw
    const res = await deleteGithubIssueComment({
      repo: 'org/repo',
      id: 98765,
      env: baseEnv,
    });
    assert.equal(res, false);
  });

  test('rejects invalid comment id', async () => {
    await assert.rejects(
      deleteGithubIssueComment({ repo: 'org/repo', id: 'not-a-number', env: baseEnv }),
      /id/,
    );
    await assert.rejects(
      deleteGithubIssueComment({ repo: 'org/repo', id: -1, env: baseEnv }),
      /id/,
    );
  });
});

describe('mocked gh: listGithubIssueComments', () => {
  test('retrieves and parses comments list with pagination flags', async () => {
    setupFakeGh({
      default: {
        code: 0,
        stdout: JSON.stringify([
          { id: 1, body: 'first', user: { login: 'user1' }, html_url: 'u1' },
          { id: 2, body: 'second', user: { login: 'user2' }, html_url: 'u2' },
        ]),
      },
    });

    const list = await listGithubIssueComments({
      repo: 'org/repo',
      issue: 7,
      env: baseEnv,
    });
    assert.equal(list.length, 2);
    assert.equal(list[0].id, 1);
    assert.equal(list[1].body, 'second');

    const recorded = calls();
    assert.equal(recorded.length, 1);
    assert.deepEqual(recorded[0].argv, [
      'api',
      '--method',
      'GET',
      'repos/org/repo/issues/7/comments',
      '--field',
      'per_page=100',
      '--paginate',
      '--slurp',
    ]);
  });
});

// ---------------------------------------------------------------------------
// 2. Markdown body with auto-posted links (artifacts as links, NOT attachments)
// ---------------------------------------------------------------------------

describe('buildProofCommentBody', () => {
  test('renders artifacts strictly as markdown links, not attachments or embeds', () => {
    const body = buildProofCommentBody({
      title: 'Visual Proof: P-009',
      summary: 'Automated run completed successfully.',
      artifacts: [
        { name: 'screenshot.png', url: 'https://cdn.example.com/screenshot.png', label: 'before/after' },
        { name: 'trace.log', url: 'https://cdn.example.com/trace.log' },
      ],
    });

    // Acceptance criterion: markdown link
    assert.match(body, /\[before\/after\]\(https:\/\/cdn\.example\.com\/screenshot\.png\)/);
    // Acceptance criterion: fallback to filename when label omitted
    assert.match(body, /\[trace\.log\]\(https:\/\/cdn\.example\.com\/trace\.log\)/);

    // Acceptance criterion: link NOT attachment
    assert.doesNotMatch(body, /!\[/, 'must not embed images (![...](...)) — links only');
    assert.doesNotMatch(body, /data:/i, 'must not include data: URLs');
    assert.doesNotMatch(body, /base64/i, 'must not include base64 payload');
    assert.doesNotMatch(body, /<img\b/i, 'must not include img tags');

    // Contains the proof marker for teardown/cleanup discovery
    assert.ok(body.includes(PROOF_MARKER));
  });

  test('auto-links bare URLs in summary so they remain links', () => {
    const body = buildProofCommentBody({
      summary: 'Inspect https://ci.example.com/build/123 for details.',
      artifacts: [{ name: 'out.txt', url: 'https://cdn.example.com/out.txt' }],
    });
    assert.match(body, /\[https:\/\/ci\.example\.com\/build\/123\]\(https:\/\/ci\.example\.com\/build\/123\)/);
  });

  test('does not double-link URLs that already are markdown links', () => {
    const body = buildProofCommentBody({
      summary: 'See [custom link](https://ci.example.com/1) now.',
      artifacts: [{ name: 'out.txt', url: 'https://cdn.example.com/out.txt' }],
    });
    assert.match(body, /\[custom link\]\(https:\/\/ci\.example\.com\/1\)/);
    assert.doesNotMatch(body, /\[\[custom link\]/);
  });

  test('rejects artifacts missing required url or name', () => {
    assert.throws(() => buildProofCommentBody({ artifacts: [{ name: 'x' }] }), /url/i);
    assert.throws(() => buildProofCommentBody({ artifacts: [{ url: 'http://x' }] }), /name/i);
    assert.throws(() => buildProofCommentBody({ artifacts: [{ name: '', url: 'http://x' }] }), /name/i);
  });

  test('includes title, summary, timestamp and metadata when provided', () => {
    const body = buildProofCommentBody({
      title: 'Run 42 Result',
      summary: 'All checks passed.',
      metadata: { commit: 'abc1234', branch: 'feat/test' },
      artifacts: [{ name: 'run.log', url: 'https://example.com/run.log' }],
    });
    assert.match(body, /### Run 42 Result/);
    assert.match(body, /All checks passed\./);
    assert.match(body, /`commit`: `abc1234`/);
    assert.match(body, /`branch`: `feat\/test`/);
  });
});

describe('mocked gh: publishProofToGithub', () => {
  test('builds body and posts comment in a single call', async () => {
    setupFakeGh({
      default: {
        stdout: JSON.stringify({
          id: 555,
          html_url: 'https://github.com/org/repo/issues/10#issuecomment-555',
        }),
      },
    });

    const res = await publishProofToGithub({
      repo: 'org/repo',
      issue: 10,
      title: 'Proof',
      summary: 'Evidence attached as links.',
      artifacts: [
        { name: 'proof.png', url: 'https://example.com/proof.png' },
      ],
      env: baseEnv,
    });

    assert.equal(res.id, 555);
    const [call] = calls();
    assert.equal(call.argv[3], 'repos/org/repo/issues/10/comments');
    const parsedBody = JSON.parse(call.stdin).body;
    assert.match(parsedBody, /\[proof\.png\]\(https:\/\/example\.com\/proof\.png\)/);
    assert.ok(parsedBody.includes(PROOF_MARKER));
  });
});

// ---------------------------------------------------------------------------
// 3. Orphaned comments cleaned up in test teardown
// ---------------------------------------------------------------------------

describe('mocked gh: cleanupOrphanedGithubComments', () => {
  test('deletes only orphaned comments carrying the marker', async () => {
    setupFakeGh({
      'repos/org/repo/issues/7/comments': {
        stdout: JSON.stringify([
          {
            id: 101,
            body: `${PROOF_MARKER}\n[artifact](https://x/a.png)`,
            user: { login: 'bot' },
          },
          {
            id: 102,
            body: 'Manual human note, please do not delete!',
            user: { login: 'human' },
          },
          {
            id: 103,
            body: `${PROOF_MARKER}\n[another](https://x/b.png)`,
            user: { login: 'bot' },
          },
        ]),
      },
      'repos/org/repo/issues/comments/101': { stdout: '' },
      'repos/org/repo/issues/comments/103': { stdout: '' },
      default: { stdout: '' },
    });

    const result = await cleanupOrphanedGithubComments({
      repo: 'org/repo',
      issue: 7,
      env: baseEnv,
    });

    assert.deepEqual(result.deletedIds, [101, 103]);
    assert.equal(result.scannedCount, 3);

    // List call first, then two DELETE calls
    const recorded = calls();
    assert.equal(recorded[0].argv[1], '--method');
    assert.equal(recorded[0].argv[2], 'GET');
    assert.equal(recorded[1].argv[2], 'DELETE');
    assert.equal(recorded[1].argv[3], 'repos/org/repo/issues/comments/101');
    assert.equal(recorded[2].argv[2], 'DELETE');
    assert.equal(recorded[2].argv[3], 'repos/org/repo/issues/comments/103');
  });

  test('respects excludeIds so current run comments are not swept as orphans', async () => {
    setupFakeGh({
      'repos/org/repo/issues/7/comments': {
        stdout: JSON.stringify([
          { id: 201, body: `${PROOF_MARKER}\nold run`, user: { login: 'bot' } },
          { id: 202, body: `${PROOF_MARKER}\nactive run`, user: { login: 'bot' } },
        ]),
      },
      default: { stdout: '' },
    });

    const result = await cleanupOrphanedGithubComments({
      repo: 'org/repo',
      issue: 7,
      excludeIds: [202],
      env: baseEnv,
    });

    assert.deepEqual(result.deletedIds, [201]);
  });
});

// ---------------------------------------------------------------------------
// 4. Real gh e2e: comment created then deleted + teardown cleanup
// ---------------------------------------------------------------------------

const E2E_REPO = process.env.SHOW_MY_WORK_E2E_GH_REPO;
const E2E_ISSUE = Number(process.env.SHOW_MY_WORK_E2E_GH_ISSUE || '1');

describe('real gh e2e: comment created then deleted', () => {
  test('creates comment with markdown links on authenticated repo, deletes it, and teardown leaves zero orphans', async (t) => {
    if (!E2E_REPO) {
      t.skip('Set SHOW_MY_WORK_E2E_GH_REPO=owner/repo to run real gh e2e');
      return;
    }

    const trackedComments = [];
    const runId = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Guaranteed teardown: delete all comments created in this test,
    // then sweep for any marked orphans.
    const teardown = async () => {
      for (const id of trackedComments) {
        try {
          await deleteGithubIssueComment({ repo: E2E_REPO, id });
        } catch {}
      }
      try {
        await cleanupOrphanedGithubComments({ repo: E2E_REPO, issue: E2E_ISSUE });
      } catch {}
    };

    try {
      // 1. Publish proof comment with an artifact link (NOT an attachment)
      const artifactUrl = 'https://raw.githubusercontent.com/alinaqi/srooter-e2e-proofs/main/README.md';
      const comment = await publishProofToGithub({
        repo: E2E_REPO,
        issue: E2E_ISSUE,
        title: `show-my-work visual proof [${runId}]`,
        summary: 'Automated e2e verification proof. Artifacts posted as links not attachments.',
        artifacts: [
          {
            name: 'README.md',
            url: artifactUrl,
            label: 'e2e proof artifact',
          },
        ],
        metadata: { runId, test: 'P-009' },
      });

      assert.ok(comment.id > 0, 'comment id must be a positive integer');
      assert.ok(typeof comment.html_url === 'string' && comment.html_url.length > 0);
      trackedComments.push(comment.id);

      // 2. Fetch the comment from GitHub to verify acceptance criteria on real API:
      //    - body contains markdown link
      //    - body contains artifact as link NOT attachment
      const allComments = await listGithubIssueComments({ repo: E2E_REPO, issue: E2E_ISSUE });
      const posted = allComments.find((c) => c.id === comment.id);
      assert.ok(posted, 'posted comment must be listed by GitHub API');

      // Acceptance criterion: markdown link with artifact url
      assert.match(
        posted.body,
        new RegExp(`\\[e2e proof artifact\\]\\(${artifactUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`),
        'comment body must contain markdown link to artifact',
      );

      // Acceptance criterion: link NOT attachment
      assert.doesNotMatch(posted.body, /!\[/, 'must not be an image attachment');
      assert.doesNotMatch(posted.body, /data:/i, 'must not contain data: URI attachment');
      assert.doesNotMatch(posted.body, /base64/i, 'must not contain base64 attachment');

      // 3. Test case: comment created then DELETED
      const deleted = await deleteGithubIssueComment({ repo: E2E_REPO, id: comment.id });
      assert.equal(deleted, true, 'deleteGithubIssueComment must report success');

      // Remove from tracked list since it is already deleted
      const idx = trackedComments.indexOf(comment.id);
      if (idx !== -1) trackedComments.splice(idx, 1);

      // Confirm with GitHub that the comment is really gone (404)
      const commentsAfter = await listGithubIssueComments({ repo: E2E_REPO, issue: E2E_ISSUE });
      assert.equal(
        commentsAfter.some((c) => c.id === comment.id),
        false,
        'comment must no longer exist after delete',
      );
    } finally {
      // 4. Acceptance criterion: orphaned comments cleaned up in test teardown
      await teardown();
      const finalComments = await listGithubIssueComments({ repo: E2E_REPO, issue: E2E_ISSUE }).catch(() => []);
      const orphans = finalComments.filter((c) => (c.body || '').includes(runId));
      assert.equal(orphans.length, 0, 'no orphaned test comments must remain');
    }
  });
});
