# AGENTS.md — show-my-work for coding agents

This repo ships `show-my-work` (alias `smw`): a CLI that turns your work into
shareable visual proof — **capture → redact → render → publish** — with
privacy enforced by the runtime, not by politeness.

If you are a coding agent (Claude Code, Codex, or any other) working in this
repository, read this file once per session.

## What to use it for

Prove UI work with evidence instead of claims: screenshot a running app,
record a flow, or attach a proof link to a PR — with PII (emails, tokens, API
keys, IPs, phone numbers) redacted locally before anything leaves the
machine.

## The two rules (enforced by the CLI — never route around them)

1. **Never send pixels off-machine without consent.** Captures stay local
   unless the user explicitly consents to that specific publish. Consent is
   per-action and expires with the process. If consent is missing, ask —
   do not publish. No `curl` uploads, no inline base64, no pasting frames
   into chat.
2. **Always redact before publish.** Every artifact passes the redaction
   stage before publishing. If redaction fails, the publish fails.

## Setup (once per machine)

```bash
npm install && npm link   # puts show-my-work and smw on PATH
show-my-work doctor       # verify browser / OCR / gh / API key
```

- Chrome or Chromium is required for capture.
- `tesseract` is optional (enables OCR-based image redaction).
- `gh` (authenticated) is optional (enables GitHub publishing).
- `OPENAI_API_KEY` is optional (AI-assisted steps only; everything else
  works offline).

## Commands

```bash
show-my-work doctor                                # environment check — run FIRST
show-my-work screenshot --url <url> [--out <dir>]  # capture + redact + report (local)
show-my-work video --url <url> --duration-ms <ms>  # record WebM (not auto-redacted)
show-my-work serve --dir <dir> [--port N]          # review artifacts on 127.0.0.1
show-my-work publish --dir <dir> --base-url <url> \
  --repo <owner/name> --issue <N>                  # links-only proof → GitHub
```

Full flag reference: `skill/references/REFERENCE.md`.

## Standard proof workflow

1. `show-my-work doctor` — report anything missing to the user first.
2. `show-my-work screenshot --url <url>` — PII is redacted locally; raw
   captures are deleted unless the user asked for `--keep-raw`.
3. `show-my-work serve --dir <dir>` — show the user the report and the
   redaction manifest (what was masked, where). Wait for confirmation.
4. Only on explicit request: `publish --dir <dir> --base-url <url>
   --repo <owner/name> --issue <N>`. Videos additionally need
   `--ack-unredacted-video` after the user has reviewed the recording.
5. Consent or acknowledgement errors from the CLI are questions for the
   user — surface them; never retry in a loop.

## Edge cases

- Browser missing → tell the user; do not fake proof with a curl scrape.
- Tesseract missing → say OCR redaction is off; deterministic text redaction
  still runs.
- Publish without `--base-url` fails → ask the user where artifacts are
  hosted; the CLI never uploads anywhere on its own.
- Never pass `--keep-raw` silently; only when the user asks.

## Skill / plugin installs (for agents that support them)

- **Claude Code skill**: copy or symlink `skill/` into
  `~/.claude/skills/show-my-work/` (or install the plugin below, which
  bundles it).
- **Claude Code plugin (mod)**: from this repo — `claude plugin install
  alinaqi/show-my-work`, or locally `claude --plugin-dir .`. Slash command:
  `/smw`.
- **Codex**: point Codex at this repository; `AGENTS.md` (this file) is read
  automatically, and the CLI is invoked via `show-my-work` / `smw` as above.
  Optional: `~/.codex/skills/show-my-work` symlink to `skill/`.

Details: [docs/agent-setup.md](docs/agent-setup.md).

## Repo layout (for maintaining this code)

- `src/capture/` — playwright-core capture engine (screenshot, video)
- `src/redact/` — text PII detector, log-stream filter, OCR, pixel redaction
- `src/render/` — HTML report renderer + local artifact server
- `src/publish/` — GitHub publisher (gh CLI, links-only markdown)
- `src/ai/` — consent-gated GPT-6 client (OpenAI-compatible endpoint)
- `src/pipeline.js`, `src/cli.js` — workflow orchestration and the CLI
- `skill/` — Agent Skills package (agentskills.io format)
- `.claude-plugin/`, `.claude/commands/` — Claude Code plugin/mod package
- `test/` — vitest suites (unit + real-browser integration + e2e)
- `scripts/e2e.mjs` — the full local workflow, runnable end to end

## Development

```bash
npm test          # vitest unit + integration suite (includes real-browser captures)
npm run e2e       # full local workflow: fixture page → redact → report → serve
```
