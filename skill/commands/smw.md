---
description: Show my work — capture, redact, render and publish a visual proof of the current session via the show-my-work CLI
argument-hint: "[capture|redact|render|publish <target>|doctor] [options]"
allowed-tools: Bash(show-my-work:*), Bash(npm:*)
---

# /smw — show-my-work slash command

You are running the `show-my-work` visual-proof skill. Route the user's request
to the `show-my-work` binary (installed from the repository root via
`npm install && npm link`).

## Agent rules — read before every invocation

1. **Never send pixels off-machine without consent.** Captures, frames, window
   titles and any text inside them stay on this machine unless the user has
   explicitly consented to that specific publish. Consent is per-action and
   expires with the process. If consent is missing, do not publish — ask.
2. **Always redact before publish.** Every artifact must pass the redaction
   stage before it can be published. No exceptions, no "just this once". If
   redaction fails, the publish fails.

Both rules are enforced by the CLI itself; your job is to not try to route
around them (no `curl` uploads, no inline base64, no pasting frames into chat).

## Usage

```bash
show-my-work doctor                                     # verify install + env; run this first
show-my-work screenshot --url <url> [--out <dir>]       # capture + redact + report, local only
show-my-work video --url <url> [--duration-ms N]        # record WebM (needs --ack-unredacted-video to publish)
show-my-work publish --dir <dir> --base-url <https-url> # build proof markdown; add --repo O/R --issue N to post to GitHub
show-my-work serve --dir <dir> [--port N]               # serve artifacts on 127.0.0.1 for review
```

## Workflow

1. Run `show-my-work doctor` first; report anything broken before continuing.
2. `screenshot --url <url>` the page. PII is redacted locally before the
   report is written; raw captures are deleted unless `--keep-raw` is passed.
   Artifacts stay local — nothing is uploaded.
3. Show the user the report (`serve` or the generated `index.html`) and the
   redaction summary — what was masked and where — and let them confirm.
4. Only on explicit user request: `publish --dir <dir> --base-url <https-url>`
   to build the proof markdown (links only), optionally posting it to a GitHub
   issue/PR with `--repo owner/name --issue N`. If the command fails with a
   consent or acknowledgement error, surface the question to the user; never
   retry in a loop.
5. `video` recordings cannot be redacted frame-by-frame: publishing one needs
   the explicit `--ack-unredacted-video` acknowledgement after manual review.

## Environment

`OPENAI_API_KEY` (optional, for AI-assisted steps), `OPENAI_BASE_URL`,
`SMW_MODEL`, `SMW_OUTPUT_DIR` — see `skill/SKILL.md` → *Environment setup*.
Everything except the optional AI steps works offline with no key.
