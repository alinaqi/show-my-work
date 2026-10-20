// Deterministic, local text redaction. Matchers are intentionally conservative:
// strings that resemble ordinary words, short IDs, dates and URLs stay intact.
// All offsets are UTF-16 indices into the original input (like String.slice).

const RULES = [
  ['KEY', /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g],
  ['KEY', /(?<![\w-])(?:AKIA|ASIA)[A-Z0-9]{16}(?![\w-])/g],
  ['KEY', /(?<![\w-])sk-(?:[A-Za-z0-9_-]{20,})(?![\w-])/g],
  ['KEY', /(?<![\w-])(?:gh[opusr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,})(?![\w-])/g],
  ['KEY', /(?<![\w-])xox[baprs]-[A-Za-z0-9-]{24,}(?![\w-])/g],
  ['KEY', /(?<![\w-])AIza[0-9A-Za-z_-]{30,}(?![\w-])/g],
  // Contextual rules mask high-entropy secrets without redacting ordinary prose.
  ['KEY', /\b(?:aws_secret_access_key|secret|api[_-]?key|client[_-]?secret)\b\s*[:=]?\s*["']?([A-Za-z0-9_+/=-]{20,})/gi, 1],
  ['TOKEN', /\bBearer\s+([A-Za-z0-9_~+/.=-]{8,})/gi, 1],
  ['TOKEN', /(?<![\w.-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?![\w.-])/g],
  ['TOKEN', /\b(?:token|password|passwd|authorization)\s*[:=]\s*["']?([^\s"']{8,})/gi, 1],
  ['EMAIL', /(?<![\w.+%-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?<![.])(?![\w-])/g],
  ['IP', /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g],
  // Require explicit separators; a continuous run of digits can be a timestamp.
  ['PHONE', /(?<![\w.])(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)|\d{2,4})[ .-]\d{2,4}[ .-]\d{4}(?![\w.-])/g],
];

/** Return sorted, non-overlapping PII hits, without modifying input. */
export function findPii(input) {
  if (typeof input !== 'string' || !input) return [];
  const candidates = [];
  for (let priority = 0; priority < RULES.length; priority++) {
    const [type, pattern, group] = RULES[priority];
    // matchAll clones the regexp: repeated calls have no shared lastIndex state.
    for (const match of input.matchAll(pattern)) {
      const value = group ? match[group] : match[0];
      const start = match.index + (group ? match[0].indexOf(value) : 0);
      if (type === 'IP' && !value.split('.').every((part) => Number(part) <= 255)) continue;
      candidates.push({ type, value, start, end: start + value.length, priority });
    }
  }
  // Prefer specific token/secret rules to email, IP or phone substrings.
  candidates.sort((a, b) => a.priority - b.priority || a.start - b.start);
  const accepted = [];
  for (const hit of candidates) {
    if (!accepted.some((prior) => hit.start < prior.end && hit.end > prior.start)) {
      accepted.push(hit);
    }
  }
  accepted.sort((a, b) => a.start - b.start);
  return accepted.map(({ type, value, start, end }) => ({ type, value, start, end }));
}

/** Replace recognized PII with typed placeholders. Does not mutate input. */
export function redactText(input, options = {}) {
  if (typeof input !== 'string' || !input) return '';
  const hits = findPii(input);
  let output = '';
  let cursor = 0;
  for (const { type, start, end } of hits) {
    output += input.slice(cursor, start) + (options.replacements?.[type] ?? `[REDACTED:${type}]`);
    cursor = end;
  }
  return output + input.slice(cursor);
}

export default redactText;
