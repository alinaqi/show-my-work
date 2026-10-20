// Deterministic, local text redaction. Matchers are intentionally conservative:
// strings that resemble ordinary words, short IDs, dates and URLs stay intact.
// All offsets are UTF-16 indices into the original input (like String.slice).

const RULES = [
  ['KEY', /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g],
  ['KEY', /(?<![\w-])(?:AKIA|ASIA)[A-Z0-9]{16}(?![\w-])/g],
  ['KEY', /(?<![\w-])sk-(?:live_|test_)?(?:[A-Za-z0-9_-]{20,})(?![\w-])/g],
  ['KEY', /(?<![\w-])(?:gh[opusr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,})(?![\w-])/g],
  ['KEY', /(?<![\w-])xox[baprs]-[A-Za-z0-9-]{24,}(?![\w-])/g],
  ['KEY', /(?<![\w-])AIza[0-9A-Za-z_-]{30,}(?![\w-])/g],
  ['TOKEN', /(?<![\w.-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?![\w.-])/g],
  // Contextual rules mask high-entropy secrets without redacting ordinary prose.
  // Three families, all case-insensitive:
  //   1. SCREAMING_SNAKE env names containing secret-ish words (KEY=, TOKEN=, ...)
  //   2. the old bare words: secret / api_key / client_secret (with or without =)
  //   3. lowercase assignments: token=, password=, passwd=, authorization=
  ['KEY', /\b(?:[A-Z][A-Z0-9_]*?(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|APIKEY|ACCESS_?KEY|PRIVATE_?KEY)[A-Z0-9_]*|aws_secret_access_key|client[_-]?secret)\b\s*[:=]?\s*["']?([A-Za-z0-9_+/=-]{6,})/gi, 1],
  ['KEY', /\b(?:secret|api[_-]?key)\b\s*[:=]?\s*["']?([A-Za-z0-9_+/=-]{20,})/gi, 1],
  ['TOKEN', /\bBearer\s+([A-Za-z0-9_~+/.=-]{8,})/gi, 1],
  ['TOKEN', /\b(?:token|password|passwd|authorization)\s*[:=]\s*["']?([^\s"']{8,})/gi, 1],
  ['EMAIL', /(?<![\w.+%-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?<![.])(?![\w-])/g],
  ['IP', /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g],
  // IBAN before PHONE so the digit groups are claimed by the right rule.
  ['IBAN', /\b[A-Z]{2}\d{2}(?:[ ]?\d{4}){2,4}[ ]?\d{1,4}\b/g],
  // Card numbers (13-19 digits, Luhn-validated in the accept step). Longest-first
  // ordering vs PHONE is handled by priority: CARD is checked before PHONE.
  ['CARD', /(?<![\d-])(?:\d[ -]?){13,19}(?![\d-])/g],
  // Phones: US (xxx) xxx-xxxx / xxx-xxx-xxxx, UK +44 ..., DE +49 ... (2 groups),
  // intl +NN with 2-4 groups.
  ['PHONE', /(?<![\w.+-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,5}\)[ .-]?|\d{2,5}[ .-])\d{3,8}(?:[ .-]\d{2,8}){0,3}(?![\w.-])/g],
  // Person names only in explicit label contexts (Name:, Author:, etc.).
  ['NAME', /\b(?:name|author|owner|user(?:name)?|account holder|admin(?:istrator)?)\s*[:=]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z']+){1,2})/gi, 1],
];

/** Return sorted, non-overlapping PII hits, without modifying input. */
/** Luhn checksum: true when the digits form a valid card number. */
function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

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
      // Out-of-range "IPs" (999.999.999.999) must not fall through to PHONE:
      // if a dotted quad was rejected for octet range, suppress digit hits
      // covering the same span.
      if (type === 'PHONE') {
        const hitEnd = start + value.length;
        const near = input.slice(Math.max(0, start - 4), hitEnd + 4);
        const quad = near.match(/(?:\d{1,3}\.){3}\d{1,3}/g) ?? [];
        if (quad.length > 0) continue;
      }
      if (type === 'CARD') {
        const digits = value.replace(/\D/g, '');
        if (digits.length < 13 || digits.length > 19 || !luhnValid(digits)) continue;
      }
      if (type === 'IBAN') {
        const compact = value.replace(/\s/g, '');
        if (compact.length < 15 || compact.length > 34) continue;
      }
      if (type === 'PHONE') {
        // A phone number has 7-15 digits; longer digit runs are cards/IDs.
        const digits = value.replace(/\D/g, '');
        if (digits.length > 15) continue;
        // Reject fragments of card-length runs: if a longer CARD candidate
        // covers a longer digit span at the same start, drop this hit.
        const isCardish = digits.length >= 13 && luhnValid(digits);
        if (isCardish) continue;
      }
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
