import http from 'node:http';
import { readFile, lstat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

/**
 * Serve generated proof artifacts over local HTTP so they are viewable
 * (and capturable) in a browser without any external hosting.
 *
 * @param {object} options
 * @param {string} options.dir  Directory whose files are served.
 * @param {number} options.port Port to listen on; 0 picks a free port.
 * @param {string} [options.host] Bind host, defaults to 127.0.0.1.
 * @returns {Promise<{server: http.Server, port: number, close: () => Promise<void>}>}
 */
export function serveArtifacts({ dir, port = 0, host = '127.0.0.1' } = {}) {
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new TypeError('serveArtifacts requires a non-empty "dir" string.');
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://${req.headers.host}`);
        // Read-only artifact viewer: only GET/HEAD.
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'content-type': 'text/plain' });
          res.end('method not allowed');
          return;
        }

        let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        if (rel === '') rel = 'index.html';

        // Never serve the raw staging directory, even when --keep-raw left
        // it in place: raw captures contain unredacted pixels.
        if (rel === '.raw' || rel.startsWith('.raw/') || rel.includes('/.raw/') || rel.includes('/.raw')) {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('forbidden: raw captures are never served');
          return;
        }

        // Path traversal guard: the resolved path must stay strictly inside
        // dir (separator-aware prefix check blocks sibling directories like
        // /proofx/ or /proof-evil/ when serving /proof). Symlinks are rejected
        // outright — a link inside the dir could point anywhere on disk.
        const dirRoot = normalize(dir);
        const resolved = normalize(join(dir, rel));
        if (resolved !== dirRoot && !resolved.startsWith(dirRoot + sep)) {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('forbidden');
          return;
        }
        let stat = null;
        try {
          stat = await lstat(resolved);
        } catch {
          stat = null; // missing file: handled below (index placeholder or 404)
        }
        if (stat?.isSymbolicLink()) {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('forbidden: symlinks are never served');
          return;
        }

        let body;
        try {
          body = await readFile(resolved);
        } catch {
          if (rel === 'index.html') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end('<!doctype html><meta charset="utf-8"><title>show-my-work</title><p>No index.html yet.</p>');
            return;
          }
          res.writeHead(404, { 'content-type': 'text/plain' });
          res.end('not found');
          return;
        }

        const type = MIME[extname(resolved).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, {
          'content-type': type,
          'content-length': body.length,
          // Artifacts may be re-captured during a run; never serve stale.
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('internal error');
      }
    });

    server.on('error', reject);
    server.listen(port, host, () => {
      const { port: actual } = server.address();
      resolve({
        server,
        port: actual,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

export default serveArtifacts;
