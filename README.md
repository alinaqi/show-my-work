# Show My Work — Agentic Visual-Proof Skill

`show-my-work` (command: `smw`) lets AI coding agents (Claude Code, Codex, …)
**prove what they did**: capture screenshots and screen recordings, scrub them
of private information, and post shareable links to GitHub.

Pipeline: **capture → redact → render → publish**

- **capture** — headless-Chrome screenshots and video of real app state
- **redact** — deterministic, local PII scrubbing (emails, keys, tokens, IPs,
  phone numbers) with OCR-based image redaction; AI assist is opt-in and
  consent-gated
- **render** — an HTML proof report served locally
- **publish** — post the proof to a GitHub issue/PR as a markdown comment

Privacy rules baked into the tool:
1. Pixels never leave the machine unless the user explicitly consents.
2. Everything is redacted before it is published anywhere.

## Status

Work in progress. Implemented and tested:

| Area | Module | Tests |
|---|---|---|
| Config schema + env overrides | `src/config.js` | ✅ |
| Text PII detector / anonymizer | `src/redact/text-pii.js` | ✅ |
| Streaming log PII filter | `src/redact/stream.js` | ✅ |
| GPT-6 AI client + consent gate | `src/ai/client.js` | ✅ |
| GitHub publisher (`gh api`) | `src/publish/github.js` | ✅ |
| Local artifact server | `src/render/server.js` | ✅ |

Coming next: capture engine (Playwright), image redaction (OCR), CLI wiring,
Claude Code / Codex skill package.

## Setup

```sh
npm install
npm test                 # node test suites (vitest run also available)
node scripts/serve.mjs   # serve generated proofs at http://127.0.0.1:<port>/
```

## Environment Keys

All optional; the tool degrades to deterministic-only redaction without them.

- `OPENAI_API_KEY` — GPT-6 access for consent-gated AI region suggestions
- `SHOW_MY_WORK_INPUT_PATH` / `SHOW_MY_WORK_INPUT_GLOB` — capture inputs
- `SHOW_MY_WORK_REDACT_PRESETS` / `SHOW_MY_WORK_REDACT_BLUR_STRENGTH` — redaction tuning
- `SHOW_MY_WORK_RENDER_TEMPLATE` / `SHOW_MY_WORK_RENDER_WIDTH` — report rendering
- `SHOW_MY_WORK_PUBLISH_URL` / `SHOW_MY_WORK_PUBLISH_DIR` — proof output target

Publishing to GitHub uses the `gh` CLI (`gh auth login` once).

## Usage

See [docs/usage.md](docs/usage.md).

## CI

```sh
npm test
```
