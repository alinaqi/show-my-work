---
name: show-my-work
description: Capture screenshots and screen recordings of web pages or local apps, redact PII locally (emails, tokens, API keys, IPs, phone numbers), and publish shareable proof links to GitHub. Use when the user asks to show, prove, verify, or demo work visually, when attaching a screenshot or video as evidence, or when sharing UI progress in a PR or issue.
license: MIT
compatibility: Requires Node.js 18+ and a Chrome/Chromium browser. Optional: tesseract for OCR-based image redaction, gh CLI for GitHub publishing, OPENAI_API_KEY for AI-assisted steps.
metadata:
  author: alinaqi
  version: "0.1.0"
  repository: https://github.com/alinaqi/show-my-work
allowed-tools: Bash(show-my-work:*) Bash(smw:*)
---

# show-my-work — agentic visual proof

Turn the current session into shareable visual proof:
**capture → redact → render → publish**, with privacy enforced by the
runtime, not by politeness.

## Agent rules (non-negotiable)

These rules are enforced by the CLI itself. Your job is to never route around
them — no `curl` uploads, no inline base64, no pasting frames into chat.

1. **Never send pixels off-machine without consent.** Captures, frames, window
   titles and the text inside them stay on this machine unless the user has
   explicitly consented to that specific publish. Consent is per-action and
   expires with the process. If consent is missing, do not publish — ask.
2. **Always redact before publish.** Every artifact must pass the redaction
   stage before it can be published. No exceptions. If redaction fails, the
   publish fails.

## Quick start

```bash
show-my-work doctor                                # run this FIRST; verifies browser/OCR/gh
show-my-work screenshot --url <url> [--out <dir>]  # capture + redact + report, local only
show-my-work publish --dir <dir> --base-url <https-url> \
                      [--repo owner/repo --issue N] # build proof markdown; optionally post to GitHub
```

If `show-my-work` is not on PATH, from the repo root run:
`npm install && npm link`, or invoke `npx --no -p . show-my-work <command>`.

## Workflow

1. **Verify the environment**: `show-my-work doctor`. If it reports anything
   missing (browser, tesseract, gh), tell the user what is absent and what
   still works before continuing.
2. **Capture**: `show-my-work screenshot --url <url>`. Only `http(s)` URLs and
   existing local file paths are accepted. PII is redacted locally before the
   report is written; raw captures are deleted unless `--keep-raw` is passed.
   Artifacts stay local — nothing is uploaded.
3. **Review**: show the user the report (`show-my-work serve --dir <dir>`, or
   open the generated `index.html`) and the redaction manifest — what was
   masked and where. Let the user confirm before any publish.
4. **Publish (only on explicit request)**:
   `show-my-work publish --dir <dir> --base-url <https-url>` builds a
   links-only proof body; add `--repo owner/name --issue N` to post it to a
   GitHub issue/PR. If the command fails with a consent or acknowledgement
   error, surface the question to the user — never retry in a loop.
5. **Video**: `show-my-work video --url <url> --duration-ms N`. Videos cannot
   be redacted frame-by-frame: publishing one requires the explicit
   `--ack-unredacted-video` acknowledgement after manual review.

## Common cases

| The user says | You run |
|---|---|
| "show me what the page looks like" | `show-my-work screenshot --url <url>` then `serve` |
| "prove it works" / "screenshot as evidence" | screenshot, then show the redaction manifest |
| "post the proof to the PR" | `publish --dir … --base-url … --repo O/R --issue N` (ask for consent if not given) |
| "record a video of the flow" | `video --url … --duration-ms …`; warn that videos are not auto-redacted |
| "is it installed correctly?" | `doctor` and report each line |

## Edge cases

- **`doctor` reports browser MISSING**: no Chrome/Chromium found. Ask the user
  to install Chrome or set `SHOW_MY_WORK_CHROME_PATH`. Do not fall back to
  curl-scraping the page as "proof".
- **`doctor` reports tesseract unavailable**: OCR redaction is disabled; the
  deterministic text redaction still works on text layers, but say so.
- **Publish without `--base-url` fails**: publish needs artifacts to be
  hosted somewhere reachable; ask the user for the base URL of the host.
- **Consent errors from the CLI**: they are questions to the user, not
  failures to retry. Stop and ask.
- **`--keep-raw`**: keeps the unredacted original on disk. Never enable it
  silently; only when the user asks.

## Environment setup

Optional — every command except AI-assisted steps works offline with no key.
Only variables the CLI actually reads are listed:

```sh
# .env or shell profile; all optional
export OPENAI_API_KEY=sk-...            # AI-assisted steps only (consent-gated);
                                        # default env var name, overridable per client
export SHOW_MY_WORK_CHROME_PATH=        # explicit Chrome/Chromium path (auto-detected otherwise)
export SHOW_MY_WORK_FFMPEG_PATH=        # explicit ffmpeg path for video (auto-detected otherwise)
export SMW_SCRATCH_DIR=                 # dir for throwaway browser profiles (default: OS tmpdir)
export SMW_CHROME_NO_SANDBOX=1          # ONLY for containerized CI; adds --no-sandbox
```

Defaults the CLI uses: model `gpt-6`, OpenAI-compatible endpoint, artifacts
written to `dist/proof` (override with `--out`). See the repo's `.env.example`.

## Commands

The skill ships a Claude Code slash command: `skill/commands/smw.md` (`/smw`).
Every stage is also a direct CLI subcommand (screenshot, video, publish,
serve, doctor) — see [references/REFERENCE.md](references/REFERENCE.md).

## Reference

- Full CLI reference and flags: [references/REFERENCE.md](references/REFERENCE.md)
- Slash command for Claude Code: [commands/smw.md](commands/smw.md)
- Repo docs: README · usage
