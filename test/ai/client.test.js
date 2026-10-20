import test, { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import {
  AiClient,
  createAiClient,
  isKeyPresent,
  MissingApiKeyError,
  AiClientError,
  DEFAULT_MODEL,
  DEFAULT_API_KEY_ENV,
  DEFAULT_ENDPOINT,
} from '../../src/ai/client.js';
import {
  grantConsent,
  revokeConsent,
  hasConsent,
  assertConsent,
  ConsentRequiredError,
} from '../../src/ai/consent.js';

// Fake key material, split so secret scanners do not flag the fixture source.
const SK_VALID = ['sk-valid', '-key-1234567890'].join('');
const SK_TEST = ['sk-test', '-key-1234567890'].join('');

// Every client in this suite gets an injected `env` and `fetch`: no assertion
// depends on the host machine, and no test can reach the network.
const jsonResponse = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });

describe('AI Client and Consent Gate', () => {
  beforeEach(() => {
    revokeConsent();
  });

  describe('isKeyPresent() detection', () => {
    it('returns true when env var is present and non-empty', () => {
      const env = { OPENAI_API_KEY: 'sk-test-mock-key-1234567890' };
      assert.equal(isKeyPresent({ env }), true);

      const client = new AiClient({ env });
      assert.equal(client.isKeyPresent(), true);
    });

    it('returns false when env var is missing, empty or whitespace', () => {
      assert.equal(isKeyPresent({ env: {} }), false);
      assert.equal(isKeyPresent({ env: { OPENAI_API_KEY: '' } }), false);
      assert.equal(isKeyPresent({ env: { OPENAI_API_KEY: '   ' } }), false);

      const client = new AiClient({ env: {} });
      assert.equal(client.isKeyPresent(), false);
    });

    it('returns true when explicit apiKey is provided in config', () => {
      const client = new AiClient({ apiKey: 'explicit-key-xyz', env: {} });
      assert.equal(client.isKeyPresent(), true);
      assert.equal(isKeyPresent({ apiKey: 'explicit-key-xyz', env: {} }), true);
    });

    it('returns false when explicit apiKey is empty or whitespace', () => {
      assert.equal(isKeyPresent({ apiKey: '', env: {} }), false);
      assert.equal(isKeyPresent({ apiKey: '   ', env: {} }), false);
    });

    it('never leaks the key value through the return value or client inspection', () => {
      const secret = 'sk-ultra-secret-should-never-leak-99999';
      const client = new AiClient({ apiKey: secret, env: {} });

      const result = client.isKeyPresent();
      assert.equal(typeof result, 'boolean');
      assert.equal(result, true);

      assert.ok(!JSON.stringify(client).includes(secret), 'JSON serialization must not leak apiKey');
      assert.ok(!String(client).includes(secret), 'toString() must not leak apiKey');
      assert.ok(!inspect(client, { depth: 4 }).includes(secret), 'util.inspect must not leak apiKey');
      assert.ok(!Object.keys(client).some((k) => /key/i.test(k)), 'no own enumerable key-ish property');
    });

    it('respects the env var name from config', () => {
      const env = {
        MY_CUSTOM_AI_KEY: 'sk-custom-var-val-12345678',
        OPENAI_API_KEY: '',
      };
      const client = new AiClient({ env, apiKeyEnv: 'MY_CUSTOM_AI_KEY' });
      assert.equal(client.isKeyPresent(), true);

      const clientMissing = new AiClient({ env: {}, apiKeyEnv: 'MY_CUSTOM_AI_KEY' });
      assert.equal(clientMissing.isKeyPresent(), false);
    });
  });

  describe('missing key error handling', () => {
    it('throws a typed MissingApiKeyError with an actionable message', async () => {
      grantConsent();
      const client = new AiClient({
        env: {},
        apiKeyEnv: 'OPENAI_API_KEY',
        fetch: async () => {
          throw new Error('Network should never be called');
        },
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'hello' }] }),
        (err) => {
          assert.ok(err instanceof MissingApiKeyError, 'must be a MissingApiKeyError');
          assert.ok(err instanceof AiClientError, 'must be part of the AiClientError family');
          assert.equal(err.name, 'MissingApiKeyError');
          assert.equal(err.code, 'MISSING_API_KEY');
          assert.equal(err.envVarName, 'OPENAI_API_KEY');
          assert.match(err.message, /OPENAI_API_KEY/);
          assert.match(err.message, /not set or empty|set/i);
          return true;
        }
      );
    });

    it('names the configured custom env var in the error message', async () => {
      grantConsent();
      const client = new AiClient({
        env: {},
        apiKeyEnv: 'CUSTOM_GPT_KEY',
        fetch: async () => {
          throw new Error('Network should never be called');
        },
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'test' }] }),
        (err) => {
          assert.equal(err.name, 'MissingApiKeyError');
          assert.equal(err.envVarName, 'CUSTOM_GPT_KEY');
          assert.match(err.message, /CUSTOM_GPT_KEY/);
          return true;
        }
      );
    });
  });

  describe('consent-gated execution', () => {
    it('blocks the request and throws a typed ConsentRequiredError when consent is withheld', async () => {
      let fetchCalled = false;
      const client = new AiClient({
        apiKey: SK_VALID,
        env: {},
        fetch: async () => {
          fetchCalled = true;
          return jsonResponse({ choices: [] });
        },
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'hello' }] }),
        (err) => {
          assert.ok(err instanceof ConsentRequiredError);
          assert.equal(err.name, 'ConsentRequiredError');
          assert.equal(err.code, 'CONSENT_REQUIRED');
          assert.match(err.message, /consent/i);
          return true;
        }
      );

      assert.equal(fetchCalled, false, 'fetch must not be called when consent is withheld');
    });

    it('allows the request once global consent is granted via grantConsent()', async () => {
      grantConsent();
      let called = false;
      const client = new AiClient({
        apiKey: SK_VALID,
        env: {},
        fetch: async () => {
          called = true;
          return jsonResponse({
            choices: [{ message: { role: 'assistant', content: 'Hello there!' } }],
          });
        },
      });

      const response = await client.chat({ messages: [{ role: 'user', content: 'hi' }] });
      assert.equal(called, true);
      assert.equal(response.choices[0].message.content, 'Hello there!');
    });

    it('allows the request with per-call or per-client consent while global consent is denied', async () => {
      assert.equal(hasConsent(), false);

      let callCount = 0;
      const client = new AiClient({
        apiKey: SK_VALID,
        env: {},
        fetch: async () => {
          callCount++;
          return jsonResponse({ choices: [] });
        },
      });

      await client.chat({ messages: [{ role: 'user', content: 'test' }] }, { consent: true });
      assert.equal(callCount, 1);

      const clientWithConsent = new AiClient({
        apiKey: SK_VALID,
        env: {},
        consent: true,
        fetch: async () => {
          callCount++;
          return jsonResponse({ choices: [] });
        },
      });

      await clientWithConsent.chat({ messages: [{ role: 'user', content: 'test 2' }] });
      assert.equal(callCount, 2);
    });

    it('revoking consent blocks subsequent calls again', async () => {
      grantConsent();
      const client = new AiClient({
        apiKey: SK_VALID,
        env: {},
        fetch: async () => jsonResponse({ choices: [] }),
      });

      await client.chat({ messages: [{ role: 'user', content: 'first' }] });

      revokeConsent();
      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'second' }] }),
        ConsentRequiredError
      );
    });

    it('an explicit consent: false denies even while global consent is granted', async () => {
      grantConsent();
      let fetchCalled = false;
      const client = new AiClient({
        apiKey: SK_VALID,
        env: {},
        fetch: async () => {
          fetchCalled = true;
          return jsonResponse({ choices: [] });
        },
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'x' }] }, { consent: false }),
        ConsentRequiredError
      );

      const deniedClient = new AiClient({
        apiKey: SK_VALID,
        env: {},
        consent: false,
        fetch: async () => {
          fetchCalled = true;
          return jsonResponse({ choices: [] });
        },
      });
      await assert.rejects(
        () => deniedClient.chat({ messages: [{ role: 'user', content: 'x' }] }),
        ConsentRequiredError
      );

      assert.equal(fetchCalled, false, 'an explicit deny must never reach fetch');
    });

    it('accepts a custom consent gate hook', async () => {
      const seen = [];
      const client = new AiClient({
        apiKey: 'sk-gate-hook',
        env: {},
        consentGate: (value) => {
          seen.push(value);
          if (value !== 'custom-token') throw new ConsentRequiredError();
        },
        fetch: async () => jsonResponse({ choices: [] }),
      });

      await client.chat(
        { messages: [{ role: 'user', content: 'x' }] },
        { consent: 'custom-token' }
      );
      assert.deepEqual(seen, ['custom-token']);
    });
  });

  describe('model configuration and defaults', () => {
    it('defaults the model to "gpt-6" and the endpoint to the OpenAI-compatible base URL', async () => {
      grantConsent();
      let capturedUrl = null;
      let capturedBody = null;
      const client = new AiClient({
        env: { OPENAI_API_KEY: 'sk-defaults-check-1234' },
        fetch: async (url, opts) => {
          capturedUrl = url;
          capturedBody = JSON.parse(opts.body);
          return jsonResponse({ choices: [] });
        },
      });

      await client.chat({ messages: [{ role: 'user', content: 'hi' }] });

      assert.equal(capturedUrl, 'https://api.openai.com/v1/chat/completions');
      assert.equal(capturedBody.model, 'gpt-6');
      assert.equal(DEFAULT_MODEL, 'gpt-6');
      assert.equal(DEFAULT_API_KEY_ENV, 'OPENAI_API_KEY');
      assert.equal(DEFAULT_ENDPOINT, 'https://api.openai.com/v1');
    });

    it('uses the model from client config when provided', async () => {
      grantConsent();
      let capturedBody = null;
      const client = new AiClient({
        apiKey: SK_TEST,
        env: {},
        model: 'gpt-6-turbo-custom',
        fetch: async (url, opts) => {
          capturedBody = JSON.parse(opts.body);
          return jsonResponse({ choices: [] });
        },
      });

      await client.chat({ messages: [{ role: 'user', content: 'ping' }] });
      assert.equal(capturedBody.model, 'gpt-6-turbo-custom');
    });

    it('lets a single call override the model', async () => {
      grantConsent();
      let capturedBody = null;
      const client = new AiClient({
        apiKey: SK_TEST,
        env: {},
        model: 'gpt-6',
        fetch: async (url, opts) => {
          capturedBody = JSON.parse(opts.body);
          return jsonResponse({ choices: [] });
        },
      });

      await client.chat({
        model: 'gpt-6-override',
        messages: [{ role: 'user', content: 'ping' }],
      });
      assert.equal(capturedBody.model, 'gpt-6-override');
    });
  });

  describe('mock fetch receives the correct request', () => {
    it('posts to {endpoint}/chat/completions with auth header and JSON body', async () => {
      grantConsent();
      let capturedUrl = null;
      let capturedOptions = null;

      const client = new AiClient({
        apiKey: 'sk-mock-key-secret-999',
        env: {},
        endpoint: 'https://custom-openai-compat.api/v1/',
        fetch: async (url, opts) => {
          capturedUrl = url;
          capturedOptions = opts;
          return jsonResponse({
            id: 'chatcmpl-123',
            object: 'chat.completion',
            model: 'gpt-6',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Proof validated.' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          });
        },
      });

      const result = await client.chat({
        messages: [
          { role: 'system', content: 'You are a visual proof assistant.' },
          { role: 'user', content: 'Verify screenshot.' },
        ],
        temperature: 0.2,
      });

      assert.equal(capturedUrl, 'https://custom-openai-compat.api/v1/chat/completions');

      assert.equal(capturedOptions.method, 'POST');
      const headers = new Headers(capturedOptions.headers);
      assert.equal(headers.get('content-type'), 'application/json');
      assert.equal(headers.get('authorization'), 'Bearer sk-mock-key-secret-999');

      const parsedBody = JSON.parse(capturedOptions.body);
      assert.equal(parsedBody.model, 'gpt-6');
      assert.equal(parsedBody.temperature, 0.2);
      assert.equal(parsedBody.messages.length, 2);
      assert.equal(parsedBody.messages[0].role, 'system');
      assert.equal(parsedBody.messages[1].content, 'Verify screenshot.');
      assert.equal(capturedOptions.signal, undefined, 'no abort signal unless a timeout is configured');

      assert.equal(result.id, 'chatcmpl-123');
      assert.equal(result.choices[0].message.content, 'Proof validated.');
    });

    it('surfaces HTTP failures as a typed AiClientError with the status', async () => {
      grantConsent();
      const client = new AiClient({
        apiKey: 'sk-mock-key',
        env: {},
        fetch: async () =>
          new Response(
            JSON.stringify({
              error: {
                message: 'Rate limit exceeded',
                type: 'rate_limit_error',
                code: 'rate_limit_exceeded',
              },
            }),
            { status: 429, statusText: 'Too Many Requests' }
          ),
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'test' }] }),
        (err) => {
          assert.ok(err instanceof AiClientError, 'HTTP failures are part of the AiClientError family');
          assert.equal(err.name, 'AiHttpError');
          assert.equal(err.code, 'AI_HTTP_ERROR');
          assert.equal(err.status, 429);
          assert.match(err.message, /Rate limit exceeded/);
          assert.match(err.message, /429/);
          return true;
        }
      );
    });

    it('complete() sends a single user message and returns the assistant text', async () => {
      grantConsent();
      let capturedBody = null;
      const client = new AiClient({
        apiKey: 'sk-complete-helper',
        env: {},
        fetch: async (url, opts) => {
          capturedBody = JSON.parse(opts.body);
          return jsonResponse({
            choices: [{ message: { role: 'assistant', content: 'Summary of the proof.' } }],
          });
        },
      });

      const text = await client.complete('Summarize this proof', { consent: true });
      assert.equal(capturedBody.messages.length, 1);
      assert.equal(capturedBody.messages[0].role, 'user');
      assert.equal(capturedBody.messages[0].content, 'Summarize this proof');
      assert.equal(text, 'Summary of the proof.');
    });

    it('complete() prepends an optional system prompt', async () => {
      grantConsent();
      let capturedBody = null;
      const client = new AiClient({
        apiKey: 'sk-complete-helper',
        env: {},
        fetch: async (url, opts) => {
          capturedBody = JSON.parse(opts.body);
          return jsonResponse({ choices: [{ message: { content: 'ok' } }] });
        },
      });

      await client.complete('Describe the redaction', {
        consent: true,
        system: 'You are a visual proof assistant.',
        params: { temperature: 0 },
      });

      assert.equal(capturedBody.messages.length, 2);
      assert.equal(capturedBody.messages[0].role, 'system');
      assert.equal(capturedBody.messages[0].content, 'You are a visual proof assistant.');
      assert.equal(capturedBody.messages[1].content, 'Describe the redaction');
      assert.equal(capturedBody.temperature, 0);
    });
  });

  describe('request and response logging with redaction applied', () => {
    it('redacts auth headers, keys and PII in logged requests and responses', async () => {
      grantConsent();
      const logs = [];
      const customLogger = {
        debug: (msg, meta) => logs.push({ level: 'debug', msg, meta }),
        info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
        warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
        error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
      };

      const rawApiKey = ['sk-super-secret', '-api-key-998877'].join('');
      const promptEmail = 'alice.engineer@example.com';
      const promptSecret = ['AKIA', '1234567890ABCDEF'].join('');
      const responseApiKeyLeak = ['sk-another', '-leaked-key-12345678'].join('');

      const client = new AiClient({
        apiKey: rawApiKey,
        env: {},
        logger: customLogger,
        fetch: async () =>
          jsonResponse({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: `Received request from ${promptEmail}. Found leaked secret ${responseApiKeyLeak}.`,
                },
              },
            ],
          }),
      });

      // The caller still receives the raw completion; only logs are redacted.
      const result = await client.chat({
        messages: [
          {
            role: 'user',
            content: `Hello ${promptEmail}, your AWS key is ${promptSecret} and OpenAI key is ${rawApiKey}.`,
          },
        ],
      });
      assert.ok(result.choices[0].message.content.includes(promptEmail));

      assert.ok(logs.length >= 2, 'request and response must both be logged');
      assert.ok(logs.some((e) => e.msg === 'ai.request'));
      assert.ok(logs.some((e) => e.msg === 'ai.response'));

      const stringifiedLogs = JSON.stringify(logs);
      assert.ok(!stringifiedLogs.includes(rawApiKey), 'raw API key must never appear in logs');
      assert.ok(!stringifiedLogs.includes(promptSecret), 'AWS key from the prompt must be redacted');
      assert.ok(!stringifiedLogs.includes(responseApiKeyLeak), 'leaked key in the response must be redacted');
      assert.ok(!stringifiedLogs.includes(promptEmail), 'email in the prompt and response must be redacted');
      assert.ok(
        stringifiedLogs.includes('[REDACTED'),
        'redaction placeholders must be present in logs'
      );

      const requestLog = logs.find((e) => e.msg === 'ai.request');
      assert.equal(requestLog.meta.method, 'POST');
      assert.equal(requestLog.meta.url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(requestLog.meta.headers.Authorization, 'Bearer [REDACTED:TOKEN]');
      assert.match(requestLog.meta.body.messages[0].content, /\[REDACTED:EMAIL\]/);
      assert.match(requestLog.meta.body.messages[0].content, /\[REDACTED:KEY\]/);

      const responseLog = logs.find((e) => e.msg === 'ai.response');
      assert.equal(responseLog.meta.status, 200);
      assert.match(responseLog.meta.body.choices[0].message.content, /\[REDACTED:EMAIL\]/);
    });

    it('supports function-form loggers with the same redaction guarantees', async () => {
      grantConsent();
      const entries = [];
      const client = new AiClient({
        apiKey: 'sk-fn-logger-secret-abcdef',
        env: {},
        logger: (level, msg, meta) => entries.push({ level, msg, meta }),
        fetch: async () => jsonResponse({ choices: [{ message: { content: 'ok' } }] }),
      });

      await client.chat({ messages: [{ role: 'user', content: 'hello' }] });

      assert.ok(entries.some((e) => e.msg === 'ai.request'));
      assert.ok(entries.some((e) => e.msg === 'ai.response'));
      assert.ok(!JSON.stringify(entries).includes('sk-fn-logger-secret-abcdef'));
    });

    it('redacts contextual secrets such as "password:" and "api_key:" in logs', async () => {
      grantConsent();
      const entries = [];
      const client = new AiClient({
        apiKey: ['sk-contextual', '-secret-123456'].join(''),
        env: {},
        logger: (level, msg, meta) => entries.push({ level, msg, meta }),
        fetch: async () => jsonResponse({ choices: [{ message: { content: 'done' } }] }),
      });

      await client.chat({
        messages: [
          {
            role: 'user',
            content: ['my password: hunter2secret and api_key: ', '8f3a91bc77de0451 are here'].join(''),
          },
        ],
      });

      const logged = JSON.stringify(entries);
      assert.ok(!logged.includes('hunter2secret'), 'password value must be redacted');
      assert.ok(!logged.includes('8f3a91bc77de0451'), 'api_key value must be redacted');
      assert.ok(logged.includes('REDACTED:TOKEN'), 'redaction placeholder must be present');
    });
  });

  describe('validation and transport edge cases', () => {
    it('rejects a chat call without messages using a typed error', async () => {
      grantConsent();
      const client = new AiClient({
        apiKey: 'sk-validation',
        env: {},
        fetch: async () => {
          throw new Error('fetch must not be called for invalid input');
        },
      });

      await assert.rejects(
        () => client.chat({}),
        (err) => {
          assert.ok(err instanceof AiClientError);
          assert.equal(err.code, 'INVALID_MESSAGES');
          return true;
        }
      );
    });

    it('rejects streaming requests explicitly instead of failing silently', async () => {
      grantConsent();
      const client = new AiClient({
        apiKey: 'sk-validation',
        env: {},
        fetch: async () => {
          throw new Error('fetch must not be called for unsupported input');
        },
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'x' }], stream: true }),
        (err) => {
          assert.ok(err instanceof AiClientError);
          assert.equal(err.code, 'STREAM_UNSUPPORTED');
          return true;
        }
      );
    });

    it('passes an AbortSignal to fetch when timeoutMs is configured', async () => {
      grantConsent();
      let capturedSignal;
      const client = new AiClient({
        apiKey: 'sk-timeout',
        env: {},
        timeoutMs: 5000,
        fetch: async (url, opts) => {
          capturedSignal = opts.signal;
          return jsonResponse({ choices: [] });
        },
      });

      await client.chat({ messages: [{ role: 'user', content: 'x' }] });
      assert.ok(capturedSignal instanceof AbortSignal);
    });

    it('converts an aborted request into a typed timeout error', async () => {
      grantConsent();
      const client = new AiClient({
        apiKey: 'sk-timeout',
        env: {},
        timeoutMs: 10,
        fetch: (url, opts) =>
          new Promise((resolve, reject) => {
            opts.signal?.addEventListener('abort', () => {
              const error = new Error('This operation was aborted');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'x' }] }),
        (err) => {
          assert.ok(err instanceof AiClientError);
          assert.equal(err.code, 'AI_TIMEOUT');
          return true;
        }
      );
    });

    it('fails fast with a typed error when no fetch implementation exists', async () => {
      grantConsent();
      // Simulate an environment without fetch: never let a real request escape.
      const originalFetch = globalThis.fetch;
      globalThis.fetch = undefined;
      try {
        const client = new AiClient({ apiKey: 'sk-no-fetch', env: {} });
        await assert.rejects(
          () => client.chat({ messages: [{ role: 'user', content: 'x' }] }),
          (err) => {
            assert.ok(err instanceof AiClientError);
            assert.equal(err.code, 'NO_FETCH_IMPL');
            assert.match(err.message, /pass \{ fetch \}/i);
            return true;
          }
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('a permissive custom redactor still cannot leak the active key', async () => {
      grantConsent();
      const entries = [];
      const secret = 'sk-custom-redact-key-abcdef1234';
      const client = new AiClient({
        apiKey: secret,
        env: {},
        redact: (text) => text, // identity: the worst possible redactor
        logger: (level, msg, meta) => entries.push({ level, msg, meta }),
        fetch: async () => jsonResponse({ choices: [{ message: { content: `echo ${secret}` } }] }),
      });

      const result = await client.chat({ messages: [{ role: 'user', content: `use ${secret}` }] });

      // The caller still receives raw data; only logs are redacted.
      assert.ok(result.choices[0].message.content.includes(secret));
      assert.ok(JSON.stringify(entries).includes('[REDACTED:KEY]'), 'the key is masked regardless');
      assert.ok(!JSON.stringify(entries).includes(secret), 'identity redactor cannot leak the key');
    });

    it('redacts secrets echoed back by the server in an HTTP error detail', async () => {
      grantConsent();
      const secret = 'sk-echoed-back-key-99887766';
      const client = new AiClient({
        apiKey: secret,
        env: {},
        fetch: async () =>
          new Response(
            JSON.stringify({ error: { message: `invalid key ${secret} provided` } }),
            { status: 401, statusText: 'Unauthorized' }
          ),
      });

      await assert.rejects(
        () => client.chat({ messages: [{ role: 'user', content: 'x' }] }),
        (err) => {
          assert.equal(err.name, 'AiHttpError');
          assert.equal(err.status, 401);
          assert.ok(!err.message.includes(secret), 'error detail must be redacted');
          assert.match(err.message, /REDACTED:KEY\]/);
          return true;
        }
      );
    });

    it('createAiClient() returns a fully working AiClient', () => {
      const client = createAiClient({
        env: { OPENAI_API_KEY: 'sk-factory-key-12345678' },
        fetch: async () => jsonResponse({ choices: [] }),
      });
      assert.ok(client instanceof AiClient);
      assert.equal(client.isKeyPresent(), true);
    });
  });

  describe('consent module contract', () => {
    it('assertConsent() throws when denied and passes when granted or explicitly given', () => {
      revokeConsent();
      assert.equal(hasConsent(), false);
      assert.throws(() => assertConsent(), ConsentRequiredError);

      assertConsent(true); // explicit per-call consent must not throw
      assert.doesNotThrow(() => assertConsent(true));

      grantConsent();
      assert.equal(hasConsent(), true);
      assert.doesNotThrow(() => assertConsent());
    });
  });
});
