// AI client for GPT-6 over an OpenAI-compatible /chat/completions endpoint.
//
// Guarantees enforced by test/ai/client.test.js:
//   * The API key is stored in a private field and never appears in logs,
//     error messages, JSON.stringify, util.inspect or structuredClone output.
//   * `env`, `fetch`, `logger`, `redact`, `consent` and `consentGate` are
//     injectable, so the module is fully unit-testable with zero network.
//   * Every request is consent-gated and fails fast with a typed, actionable
//     error: missing consent, missing key, HTTP failure, timeout, no fetch.
//
// Redaction contract: whatever custom `redact` is configured, the active API
// key and all credential headers are masked by the client itself before the
// custom function runs, so a log can never contain the live credential.

import { assertConsent } from './consent.js';

export {
  assertConsent,
  ConsentRequiredError,
  grantConsent,
  hasConsent,
  revokeConsent,
} from './consent.js';

export const DEFAULT_MODEL = 'gpt-6';
export const DEFAULT_API_KEY_ENV = 'OPENAI_API_KEY';
export const DEFAULT_ENDPOINT = 'https://api.openai.com/v1';
export const CHAT_COMPLETIONS_PATH = '/chat/completions';
export const DEFAULT_TIMEOUT_MS = 0; // 0 disables the timeout

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Base class for every typed error this client raises. */
export class AiClientError extends Error {
  constructor(message, code = 'AI_CLIENT_ERROR') {
    super(message);
    this.name = 'AiClientError';
    this.code = code;
  }
}

/** No API key could be resolved for the configured env var. */
export class MissingApiKeyError extends AiClientError {
  constructor(envVarName = DEFAULT_API_KEY_ENV) {
    super(
      `Missing API key: environment variable "${envVarName}" is not set or empty. ` +
        `Set "${envVarName}" in your environment (e.g. in .env) or pass { apiKey } to createAiClient().`,
      'MISSING_API_KEY'
    );
    this.name = 'MissingApiKeyError';
    this.envVarName = envVarName;
  }
}

/** The endpoint answered with a non-2xx status. */
export class AiHttpError extends AiClientError {
  constructor(status, statusText, bodyText, url) {
    let detail = '';
    try {
      const parsed = JSON.parse(bodyText);
      detail = parsed?.error?.message ?? '';
    } catch {
      detail = typeof bodyText === 'string' ? bodyText.slice(0, 300) : '';
    }
    const suffix = detail ? `: ${detail}` : '';
    super(`AI request failed with HTTP ${status}${statusText ? ` ${statusText}` : ''}${suffix}`, 'AI_HTTP_ERROR');
    this.name = 'AiHttpError';
    this.status = status;
    this.statusText = statusText;
    this.url = url;
  }
}

/** A configured timeout elapsed before the endpoint answered. */
export class AiTimeoutError extends AiClientError {
  constructor(timeoutMs) {
    super(`AI request timed out after ${timeoutMs}ms`, 'AI_TIMEOUT');
    this.name = 'AiTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

// Placeholders intentionally match src/redact/text-pii.js (P-003):
// [REDACTED:KEY], [REDACTED:TOKEN], [REDACTED:EMAIL], [REDACTED:IP].
const REDACTION_RULES = [
  [/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, '[REDACTED:KEY]'],
  [/(?<![\w-])(?:AKIA|ASIA)[A-Z0-9]{16}(?![\w-])/g, '[REDACTED:KEY]'],
  [/(?<![\w-])sk-(?:[A-Za-z0-9_-]{20,})(?![\w-])/g, '[REDACTED:KEY]'],
  [/(?<![\w-])gh[opusr]_[A-Za-z0-9_]{30,}(?![\w-])/g, '[REDACTED:KEY]'],
  [/(?<![\w-])github_pat_[A-Za-z0-9_]{30,}(?![\w-])/g, '[REDACTED:KEY]'],
  [/(?<![\w-])xox[baprs]-[A-Za-z0-9-]{24,}(?![\w-])/g, '[REDACTED:KEY]'],
  [/(?<![\w-])AIza[0-9A-Za-z_-]{30,}(?![\w-])/g, '[REDACTED:KEY]'],
  [/\bBearer\s+[A-Za-z0-9_~+/.=-]{8,}/gi, '[REDACTED:TOKEN]'],
  [/(?<![\w.-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?![\w.-])/g, '[REDACTED:TOKEN]'],
  // Contextual: mask the value after a secret-ish label. Keeps P-003 parity
  // for prompt content like "password: hunter2secret" or "api_key: abcd...".
  [/\b(?:api[_-]?key|secret|token|password|passwd|authorization|client[_-]?secret)\b\s*[:=]\s*["']?[^\s"',]{8,}/gi, '[REDACTED:TOKEN]'],
  [/(?<![\w.%-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?<![.])(?![\w-])/g, '[REDACTED:EMAIL]'],
  [/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '[REDACTED:IP]'],
];

/**
 * Redact obvious secrets and PII from free text.
 * `extraSecrets` are masked verbatim first (>= 4 chars, to avoid mangling
 * ordinary prose), then the pattern rules run.
 */
export function redactSecrets(text, extraSecrets = []) {
  if (typeof text !== 'string' || text === '') return text;
  let output = text;
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length >= 4) {
      output = output.split(secret).join('[REDACTED:KEY]');
    }
  }
  for (const [pattern, replacement] of REDACTION_RULES) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

const AUTH_HEADER_NAMES = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'cookie']);

/**
 * Mask a credential header value. The auth scheme ("Bearer ", "Basic ", ...) is
 * kept for debuggability; the credential itself is always fully masked, no
 * matter what custom redaction is configured.
 */
function redactAuthHeaderValue(value) {
  if (typeof value !== 'string' || value === '') return value;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*\s+)([\s\S]*)$/.exec(value);
  if (scheme) return `${scheme[1]}[REDACTED:TOKEN]`;
  const masked = redactSecrets(value);
  return masked === value ? '[REDACTED:TOKEN]' : masked;
}

/** Deep-copy a JSON-compatible value, redacting every string along the way. */
function redactValue(value, redactFn, depth = 0) {
  if (depth > 8) return '[REDACTED:DEPTH]';
  if (typeof value === 'string') return redactFn(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, redactFn, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactValue(item, redactFn, depth + 1);
    }
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Accept `(level, msg, meta)` functions, console-like objects, or null. */
function normalizeLogger(logger) {
  if (!logger) return null;
  if (typeof logger === 'function') return (level, msg, meta) => logger(level, msg, meta);
  if (typeof logger === 'object') {
    return (level, msg, meta) => {
      const fn =
        typeof logger[level] === 'function'
          ? logger[level]
          : typeof logger.log === 'function'
            ? logger.log
            : null;
      if (fn) fn(msg, meta);
    };
  }
  return null;
}

function normalizeEndpoint(endpoint) {
  return String(endpoint ?? DEFAULT_ENDPOINT).trim().replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class AiClient {
  /**
   * @param {object} [options]
   * @param {string} [options.apiKey]          Explicit key; wins over the env var.
   * @param {string} [options.apiKeyEnv]       Env var to read (default OPENAI_API_KEY).
   * @param {object} [options.env]             Env source (default process.env) — injectable for tests.
   * @param {string} [options.model]           Model id (default 'gpt-6').
   * @param {string} [options.endpoint]        OpenAI-compatible base URL.
   * @param {Function} [options.fetch]         Fetch implementation (default globalThis.fetch).
   * @param {Function|object} [options.logger] `(level, msg, meta)` fn or console-like object.
   * @param {boolean} [options.consent]        Instance-level consent override (false denies).
   * @param {Function} [options.consentGate]   Gate hook (default assertConsent).
   * @param {Function} [options.redact]        Custom text redactor for logs; the active
   *                                           key is always masked before it runs.
   * @param {number} [options.timeoutMs]       Request timeout; 0 disables.
   * @param {object} [options.defaultHeaders]  Extra headers for every request.
   */
  constructor(options = {}) {
    const {
      apiKey,
      apiKeyEnv = DEFAULT_API_KEY_ENV,
      env = process.env,
      model = DEFAULT_MODEL,
      endpoint = DEFAULT_ENDPOINT,
      fetch: fetchImpl = globalThis.fetch?.bind(globalThis),
      logger = null,
      consent = undefined,
      consentGate = assertConsent,
      redact = redactSecrets,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      defaultHeaders = {},
    } = options;

    if (typeof apiKeyEnv !== 'string' || !apiKeyEnv.trim()) {
      throw new AiClientError('apiKeyEnv must be a non-empty string', 'INVALID_API_KEY_ENV');
    }
    if (typeof redact !== 'function') {
      throw new AiClientError('redact must be a function', 'INVALID_REDACT');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0) {
      throw new AiClientError('timeoutMs must be a non-negative integer', 'INVALID_TIMEOUT_MS');
    }

    this.#apiKeyEnv = apiKeyEnv;
    this.#env = env ?? {};
    this.#model = model;
    this.#endpoint = normalizeEndpoint(endpoint);
    this.#fetchImpl = fetchImpl;
    this.#log = normalizeLogger(logger);
    this.#consent = consent;
    this.#consentGate = consentGate;
    this.#redact = redact;
    this.#timeoutMs = timeoutMs;
    this.#defaultHeaders = { ...defaultHeaders };

    // The key lives only in this private field: it is absent from
    // JSON.stringify, Object.keys, spread, util.inspect and structuredClone.
    this.#key = this.#resolveKey(apiKey);
  }

  #apiKeyEnv;
  #env;
  #model;
  #endpoint;
  #fetchImpl;
  #log;
  #consent;
  #consentGate;
  #redact;
  #timeoutMs;
  #defaultHeaders;
  #key;

  #resolveKey(apiKey) {
    if (typeof apiKey === 'string' && apiKey.trim()) return apiKey.trim();
    const fromEnv = this.#env?.[this.#apiKeyEnv];
    if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
    return null;
  }

  /** True when a usable API key exists. Returns a boolean, never the value. */
  isKeyPresent() {
    return this.#key !== null;
  }

  /** Name of the env var this client reads the key from (name only, no value). */
  get apiKeyEnv() {
    return this.#apiKeyEnv;
  }

  get model() {
    return this.#model;
  }

  get endpoint() {
    return this.#endpoint;
  }

  #logEntry(level, msg, meta) {
    if (!this.#log) return;
    try {
      this.#log(level, msg, meta);
    } catch {
      // Logging must never break (or crash) a request.
    }
  }

  /**
   * Redact one string for logging. The active API key is masked by the client
   * itself — unconditionally — before the (possibly custom) redactor runs, so
   * no custom configuration can leak the live credential.
   */
  #redactString(text) {
    if (typeof text !== 'string' || text === '') return text;
    let output = text;
    // The key is masked verbatim; the length guard keeps 1–3 character keys
    // from shredding ordinary prose in the log output.
    if (this.#key && this.#key.length >= 4) output = output.split(this.#key).join('[REDACTED:KEY]');
    return this.#redact(output);
  }

  #redactBodyForLog(value) {
    return redactValue(value, (text) => this.#redactString(text));
  }

  #redactHeadersForLog(headers) {
    const safe = {};
    for (const [name, value] of Object.entries(headers)) {
      safe[name] = AUTH_HEADER_NAMES.has(name.toLowerCase()) ? redactAuthHeaderValue(value) : value;
    }
    return safe;
  }

  #assertConsent(callConsent) {
    // Resolution order: per-call beats per-client; unspecified falls back to
    // the global consent record inside the gate. An explicit `false` denies.
    this.#consentGate(callConsent ?? this.#consent);
  }

  #assertFetchAvailable() {
    if (typeof this.#fetchImpl !== 'function') {
      throw new AiClientError(
        'No fetch implementation available. Pass { fetch } to createAiClient(), or run on Node 18+ ' +
          'where globalThis.fetch exists.',
        'NO_FETCH_IMPL'
      );
    }
  }

  /**
   * Send a chat-completion request to `{endpoint}/chat/completions`.
   *
   * @param {object} params OpenAI-style body: messages (required), model,
   *                        temperature, max_tokens, ... (passed through).
   * @param {object} [callOptions]
   * @param {boolean} [callOptions.consent]   Explicit consent for this call.
   * @param {string} [callOptions.model]      Model override for this call.
   * @param {object} [callOptions.headers]    Extra/overriding headers.
   * @param {number} [callOptions.timeoutMs]  Timeout override for this call.
   * @returns {Promise<object>} The parsed completion response.
   */
  async chat(params = {}, callOptions = {}) {
    if (params.stream === true) {
      throw new AiClientError(
        'Streaming responses are not supported by this client; omit `stream` or pass stream: false.',
        'STREAM_UNSUPPORTED'
      );
    }
    if (!Array.isArray(params.messages) || params.messages.length === 0) {
      throw new AiClientError(
        'chat() requires a non-empty "messages" array, e.g. [{ role: "user", content: "..." }].',
        'INVALID_MESSAGES'
      );
    }

    this.#assertConsent(callOptions.consent);

    if (this.#key === null) {
      throw new MissingApiKeyError(this.#apiKeyEnv);
    }

    this.#assertFetchAvailable();

    const model = callOptions.model ?? params.model ?? this.#model;
    const { model: _omitted, ...passthrough } = params;
    const body = { model, ...passthrough };
    const url = `${this.#endpoint}${CHAT_COMPLETIONS_PATH}`;
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.#key}`,
      ...this.#defaultHeaders,
      ...(callOptions.headers ?? {}),
    };
    const timeoutMs = callOptions.timeoutMs ?? this.#timeoutMs;
    const controller = timeoutMs > 0 ? new AbortController() : null;
    const timeoutHandle = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    this.#logEntry('debug', 'ai.request', {
      method: 'POST',
      url: this.#redactString(url),
      headers: this.#redactHeadersForLog(headers),
      body: this.#redactBodyForLog(body),
    });

    const startedAt = Date.now();
    try {
      const response = await this.#fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const bodyText = await response.text();
      const durationMs = Date.now() - startedAt;

      this.#logEntry('info', 'ai.response', {
        status: response.status,
        statusText: response.statusText,
        url: this.#redactString(url),
        durationMs,
        body: this.#redactBodyForLog(parseJson(bodyText, bodyText)),
      });

      if (!response.ok) {
        throw new AiHttpError(response.status, response.statusText, this.#redactString(bodyText), url);
      }

      const parsed = parseJson(bodyText, null);
      if (parsed === null && bodyText.trim() !== 'null') {
        throw new AiClientError(
          `AI endpoint returned a non-JSON body (HTTP ${response.status}).`,
          'INVALID_RESPONSE_BODY'
        );
      }
      return parsed;
    } catch (error) {
      if (error instanceof AiClientError) throw error;
      if (controller?.signal.aborted || error?.name === 'AbortError') {
        throw new AiTimeoutError(timeoutMs);
      }
      throw new AiClientError(`AI request failed: ${error?.message ?? 'unknown error'}`, 'AI_NETWORK_ERROR');
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  /**
   * Convenience helper: send one user prompt, return the assistant text.
   * @param {string} prompt
   * @param {object} [callOptions] Same as chat(), plus `system` (a system
   *                               prompt prepended to the messages) and `params`
   *                               (extra body parameters such as temperature).
   */
  async complete(prompt, callOptions = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new AiClientError('complete(prompt) requires a non-empty string prompt.', 'INVALID_PROMPT');
    }
    const { system, params = {}, ...rest } = callOptions;
    const messages = [];
    if (typeof system === 'string' && system.trim()) {
      messages.push({ role: 'system', content: system });
    }
    messages.push({ role: 'user', content: prompt });

    const response = await this.chat({ ...params, messages }, rest);
    const content = response?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : '';
  }
}

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Whether a usable API key exists for the given config. Returns a boolean and
 * never the value. Accepts the same key-related options as createAiClient().
 */
export function isKeyPresent(options = {}) {
  const { apiKey, apiKeyEnv = DEFAULT_API_KEY_ENV, env = process.env } = options;
  if (typeof apiKey === 'string' && apiKey.trim()) return true;
  const value = env?.[apiKeyEnv];
  return typeof value === 'string' && value.trim().length > 0;
}

/** Factory kept for discoverability; identical to `new AiClient(...)`. */
export function createAiClient(options = {}) {
  return new AiClient(options);
}

export default AiClient;
