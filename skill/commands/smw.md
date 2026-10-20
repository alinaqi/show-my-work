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
show-my-work doctor                  # verify install + env; run this first
show-my-work capture [--seconds N]   # record session locally
show-my-work redact [artifact]       # mask secrets/PII in captures + logs
show-my-work render [artifact]       # compose the visual proof
show-my-work publish <target>        # upload redacted output (requires consent)
```

## Workflow

1. Run `show-my-work doctor` first; report anything broken before continuing.
2. `capture` the session. Artifacts are written locally (default
   `.show-my-work/`), never uploaded.
3. `redact` the capture. Show the user the redaction report — what was masked
   and where — and let them confirm.
4. `render` the proof from the redacted capture.
5. Only on explicit user request: `publish <target>` to the named, opt-in
   target. If the command fails with a consent error, surface the question to
   the user; never retry in a loop.

## Environment

`OPENAI_API_KEY` (optional, for AI-assisted steps), `OPENAI_BASE_URL`,
`SMW_MODEL`, `SMW_OUTPUT_DIR` — see `skill/SKILL.md` → *Environment setup*.
Everything except the optional AI steps works offline with no key.
