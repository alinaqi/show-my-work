import { Transform } from 'node:stream';

/**
 * Standard mask values used for log/console recording.
 */
export const DEFAULT_MASKS = {
  EMAIL: '[REDACTED:EMAIL]',
  TOKEN: '[REDACTED:TOKEN]',
  KEY: '[REDACTED:KEY]',
  VALUE: '[REDACTED]',
};

/**
 * High-confidence PII and secret patterns commonly present in terminal,
 * stdout/stderr, and structured JSON logs.
 *
 * Each pattern specifies:
 *   - name: identifier for debugging / custom selection
 *   - pattern: RegExp to match
 *   - replacement: string or function(match, ...args) => string|Buffer
 */
export const DEFAULT_PATTERNS = Object.freeze([
  // RFC-5322 compatible pragmatic email match
  {
    name: 'email',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: DEFAULT_MASKS.EMAIL,
  },
  // JWT tokens: eyJ...
  {
    name: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{10,})?\b/g,
    replacement: DEFAULT_MASKS.TOKEN,
  },
  // Bearer tokens in Authorization headers / logs
  {
    name: 'bearerToken',
    pattern: /(Bearer\s+)[A-Za-z0-9_\-.~+/=]{16,}/gi,
    replacement: `$1${DEFAULT_MASKS.TOKEN}`,
  },
  // Basic auth header credentials
  {
    name: 'basicAuth',
    pattern: /(Basic\s+)[A-Za-z0-9+/=]{12,}/gi,
    replacement: `$1${DEFAULT_MASKS.TOKEN}`,
  },
  // AWS Access Key ID
  {
    name: 'awsAccessKeyId',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: DEFAULT_MASKS.KEY,
  },
  // GitHub Personal Access Tokens (classic and fine-grained)
  {
    name: 'githubToken',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,}\b/g,
    replacement: DEFAULT_MASKS.TOKEN,
  },
  // JSON credential fields: "password": "...", "client_secret": "...", etc.
  {
    name: 'jsonSecret',
    pattern:
      /("(?:password|secret|token|api[_-]?key|access[_-]?token|private[_-]?key)"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")/gi,
    replacement: `$1${DEFAULT_MASKS.VALUE}$3`,
  },
  // Key=Value credential pairs (CLI flags, env lines, log lines)
  {
    name: 'kvSecret',
    pattern:
      /\b((?:password|secret|api[_-]?key|token)=)([^\s"',;&]+)/gi,
    replacement: `$1${DEFAULT_MASKS.VALUE}`,
  },
]);

/**
 * Maximum tail length (in bytes) held back between chunk writes to catch
 * matches that span chunk boundaries. Matches longer than this are still
 * handled safely once the remainder of the token arrives.
 */
export const DEFAULT_MAX_TAIL = 512;

/**
 * Normalize options into a canonical pattern list and tail size.
 */
function normalizeOptions(options) {
  let rawPatterns;
  let maxTail = DEFAULT_MAX_TAIL;

  if (Array.isArray(options)) {
    rawPatterns = options;
  } else if (options && typeof options === 'object') {
    rawPatterns = options.patterns;
    if (typeof options.maxTail === 'number' && Number.isFinite(options.maxTail)) {
      maxTail = Math.max(0, options.maxTail);
    }
  }

  if (rawPatterns === undefined) {
    rawPatterns = DEFAULT_PATTERNS;
  }

  if (!Array.isArray(rawPatterns)) {
    throw new TypeError('patterns must be an array of pattern definitions');
  }

  const patterns = rawPatterns.map((entry, index) => {
    if (entry instanceof RegExp) {
      return {
        name: `pattern_${index}`,
        pattern: ensureGlobal(entry),
        replacement: DEFAULT_MASKS.VALUE,
      };
    }
    if (!entry || typeof entry !== 'object' || !(entry.pattern instanceof RegExp)) {
      throw new TypeError(
        `Pattern at index ${index} must be a RegExp or an object with a .pattern RegExp`,
      );
    }
    const replacement =
      entry.replacement !== undefined ? entry.replacement : DEFAULT_MASKS.VALUE;
    if (typeof replacement !== 'string' && typeof replacement !== 'function') {
      throw new TypeError(
        `Pattern replacement at index ${index} must be a string or function`,
      );
    }
    return {
      name: entry.name || `pattern_${index}`,
      pattern: ensureGlobal(entry.pattern),
      replacement,
    };
  });

  return { patterns, maxTail };
}

/**
 * Guarantee the regexp has the global flag so exec() can iterate matches.
 */
function ensureGlobal(regex) {
  if (regex.global) return regex;
  const flags = new Set(regex.flags.split(''));
  flags.add('g');
  return new RegExp(regex.source, Array.from(flags).join(''));
}

/**
 * Find all non-overlapping matches across the configured pattern list.
 *
 * Each match record: { start, end, replacement, text, captures }
 * Byte indices are guaranteed 1:1 with latin1 string character indices.
 */
function findAllMatches(latin1Text, patterns) {
  const matches = [];

  for (const { pattern, replacement } of patterns) {
    pattern.lastIndex = 0;
    let hit;
    while ((hit = pattern.exec(latin1Text)) !== null) {
      const start = hit.index;
      const end = start + hit[0].length;
      if (end === start) {
        // Prevent infinite loop on zero-width patterns
        pattern.lastIndex = start + 1;
        continue;
      }
      matches.push({
        start,
        end,
        matchText: hit[0],
        captures: hit.slice(1),
        replacement,
      });
    }
  }

  if (matches.length <= 1) return matches;

  // Sort by start ascending, then longest match first
  matches.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    return b.end - a.end;
  });

  // Filter overlapping matches: first one wins
  const nonOverlapping = [];
  let currentEnd = 0;
  for (const match of matches) {
    if (match.start >= currentEnd) {
      nonOverlapping.push(match);
      currentEnd = match.end;
    }
  }

  return nonOverlapping;
}

/**
 * Apply replacement string or function to a match record.
 */
function evaluateReplacement(match) {
  const { replacement, matchText, captures } = match;
  if (typeof replacement === 'function') {
    const res = replacement(matchText, ...captures);
    return Buffer.isBuffer(res) ? res : Buffer.from(String(res), 'utf8');
  }
  // Expand $1, $2, etc. references if present
  let expanded = replacement;
  if (expanded.includes('$')) {
    expanded = expanded.replace(/\$(\$|&|`|'|\d+)/g, (dollar, ref) => {
      if (ref === '$') return '$';
      if (ref === '&') return matchText;
      const idx = Number.parseInt(ref, 10);
      if (!Number.isNaN(idx)) {
        return captures[idx - 1] !== undefined ? captures[idx - 1] : '';
      }
      return dollar;
    });
  }
  return Buffer.from(expanded, 'utf8');
}

/**
 * Redact byte ranges within a buffer using the precomputed match list.
 * Original non-PII slices are cut directly from the input buffer.
 *
 * @param {Buffer} buffer
 * @param {Array} matches - sorted, non-overlapping matches
 * @param {number} startOffset - byte offset to start from
 * @param {number} endOffset - byte offset up to which to emit
 * @returns {Buffer} redacted slice
 */
function spliceBuffer(buffer, matches, startOffset, endOffset) {
  if (startOffset >= endOffset) return Buffer.alloc(0);

  const parts = [];
  let cursor = startOffset;

  for (const match of matches) {
    if (match.end <= startOffset) continue;
    if (match.start >= endOffset) break;

    if (match.start > cursor) {
      parts.push(buffer.subarray(cursor, match.start));
    }

    const replacementBuf = evaluateReplacement(match);
    parts.push(replacementBuf);
    cursor = match.end;
  }

  if (cursor < endOffset) {
    parts.push(buffer.subarray(cursor, endOffset));
  }

  return parts.length === 1 && parts[0] === buffer
    ? buffer.subarray(startOffset, endOffset)
    : Buffer.concat(parts);
}

/**
 * Create a Node Transform stream that consumes raw chunks (stdout/stderr)
 * and emits byte-for-byte identical content except where PII patterns match,
 * where they are replaced with redacting masks.
 *
 * Matches that cross chunk boundaries are redacted safely by retaining a
 * trailing sliding window (`maxTail`).
 *
 * @param {Object|Array} [options]
 * @param {Array<RegExp|{pattern: RegExp, replacement?: string|Function, name?: string}>} [options.patterns]
 * @param {number} [options.maxTail] - byte window held back until next chunk or flush
 * @returns {Transform}
 */
export function redactStream(options) {
  const { patterns, maxTail } = normalizeOptions(options);

  let carry = Buffer.alloc(0);

  return new Transform({
    transform(chunk, _encoding, callback) {
      const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      carry = carry.length === 0 ? incoming : Buffer.concat([carry, incoming]);

      if (carry.length === 0) {
        callback();
        return;
      }

      // No patterns? Fast path: emit everything up to what can be drained
      if (patterns.length === 0) {
        this.push(carry);
        carry = Buffer.alloc(0);
        callback();
        return;
      }

      // 1:1 byte-to-char mapping through latin1
      const latin1Text = carry.toString('latin1');
      const matches = findAllMatches(latin1Text, patterns);

      // Determine how far we can safely emit right now.
      // We must leave at least maxTail bytes in carry, BUT if a match is
      // currently crossing that boundary, we must hold back until the end
      // of that match (or wait for flush) so we never split a redaction.
      let safeEnd = Math.max(0, carry.length - maxTail);

      // Check if any match straddles the candidate safeEnd
      for (const match of matches) {
        if (match.start < safeEnd && match.end > safeEnd) {
          // Pull safeEnd back to before the match began
          safeEnd = match.start;
        }
      }

      // An email's local part may be longer than maxTail. If the trailing
      // characters are an unterminated email-compatible run, retain the whole
      // run: a later `@domain` could turn it into a match. Once a delimiter
      // arrives, the run is no longer a candidate and can drain normally.
      // Privacy takes precedence over bounded memory for very long tokens.
      const unfinishedLocal = /[A-Za-z0-9._%+-]+$/.exec(latin1Text);
      if (unfinishedLocal && unfinishedLocal.index < safeEnd) {
        safeEnd = unfinishedLocal.index;
      }

      if (safeEnd > 0) {
        const emitted = spliceBuffer(carry, matches, 0, safeEnd);
        if (emitted.length > 0) {
          this.push(emitted);
        }
        carry = carry.subarray(safeEnd);
      }

      callback();
    },

    flush(callback) {
      if (carry.length > 0) {
        if (patterns.length === 0) {
          this.push(carry);
        } else {
          const latin1Text = carry.toString('latin1');
          const matches = findAllMatches(latin1Text, patterns);
          const emitted = spliceBuffer(carry, matches, 0, carry.length);
          if (emitted.length > 0) {
            this.push(emitted);
          }
        }
        carry = Buffer.alloc(0);
      }
      callback();
    },
  });
}

/**
 * Convenience helper for redacting a single in-memory string.
 *
 * @param {string} text
 * @param {Object|Array} [options]
 * @returns {string}
 */
export function redactText(text, options) {
  if (!text) return '';
  const { patterns } = normalizeOptions(options);
  if (patterns.length === 0) return text;

  const buf = Buffer.from(text, 'utf8');
  const latin1Text = buf.toString('latin1');
  const matches = findAllMatches(latin1Text, patterns);
  const out = spliceBuffer(buf, matches, 0, buf.length);
  return out.toString('utf8');
}
