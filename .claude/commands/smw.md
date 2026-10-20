---
description: Show my work — capture, redact and publish visual proof of the current session via the show-my-work CLI
argument-hint: "[screenshot|video|publish|serve|doctor] [options]"
allowed-tools: Bash(show-my-work:*), Bash(smw:*), Bash(npm:*)
---

# /smw — show-my-work

You are running the `show-my-work` visual-proof plugin. Route the user's
request to the `show-my-work` binary (alias `smw`).

If the binary is missing, install it first from the repository root:

```bash
npm install && npm link
```

## Agent rules — read before every invocation

1. **Never send pixels off-machine without consent.** Captures, frames, window
   titles and any text inside them stay on this machine unless the user has
   explicitly consented to that specific publish. Consent is per-action and
   expires with the process. If consent is missing, do not publish — ask.
2. **Always redact before publish.** Every artifact must pass the redaction
   stage before it can be published. No exceptions, no "just this once". If
   redaction fails, the publish fails.

Both rules are enforced by the CLI itself; your job is to not route around
them (no `curl` uploads, no inline base64, no pasting frames into chat).

## Workflow

1. **First run in a session**: `show-my-work doctor` — verify the environment
   and report anything missing to the user before continuing.
2. **Capture**: `show-my-work screenshot --url <url>` — PII is redacted
   locally before the report is written; raw captures are deleted unless
   `--keep-raw` is passed. Artifacts stay local.
3. **Review**: `show-my-work serve --dir <dir>` and show the user the
   redaction manifest (what was masked and where). Wait for confirmation.
4. **Publish, only on explicit request**:
   `show-my-work publish --dir <dir> --base-url <https-url> --repo <owner/name> --issue <N>`
   posts a links-only proof comment to GitHub. Consent or acknowledgement
   errors are questions for the user — never retry in a loop.
5. **Video**: `show-my-work video --url <url> --duration-ms <N>`. Videos are
   NOT auto-redacted; publishing requires the explicit
   `--ack-unredacted-video` acknowledgement after manual review.

## Quick reference

```bash
show-my-work doctor                                     # verify install + env
show-my-work screenshot --url <url> [--out <dir>]       # capture + redact + report
show-my-work video --url <url> --duration-ms <ms>       # record WebM
show-my-work serve --dir <dir> [--port N]               # review on 127.0.0.1
show-my-work publish --dir <dir> --base-url <url> \
  --repo owner/name --issue N                           # links-only GitHub proof
```

Full flag reference: `skill/references/REFERENCE.md` in the plugin repo.
