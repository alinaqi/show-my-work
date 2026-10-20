# show-my-work

Agentic visual-proof skill for Claude Code and Codex: turn a coding session into
a shareable visual proof — **capture → redact → render → publish** — without ever
leaking pixels, secrets or PII off the machine unasked.

This directory is the skill package. The CLI it drives is installed from the
repository root:

```bash
npm install        # from the repo root
npm link           # puts `show-my-work` on your PATH
show-my-work --help
```

The `show-my-work` binary is the single entry point for every stage below. If
you prefer not to link, use `npx --no -p . show-my-work <command>` or
`npm run smw -- <command>` from the repo root.

---

## Agent rules (non-negotiable)

These two rules are enforced by the runtime, not by politeness. They are
repeated in `skill/commands/smw.md` so they stay in front of the agent at
execution time. `src/skill/manifest.js` carries them as machine-readable data.

1. **Never send pixels off-machine without consent.** Screenshots, recordings,
   window titles and the text inside them stay on this machine unless the user
   explicitly opts in for that specific publish. Consent is per-process and
   per-action: the AI client denies every outbound request until
   `grantConsent()` runs, and consent given for one render is not consent for
   the next. When in doubt, stop and ask.

2. **Always redact before publish.** Nothing leaves the machine — not a frame,
   not a log line, not a caption — until it has passed the redaction stage.
   Deterministic redaction runs first (keys, tokens, emails, IPs and phone
   numbers are replaced with typed placeholders such as `[REDACTED:EMAIL]`);
   anything the detector cannot classify must be treated as sensitive. If
   redaction fails, publish fails. Publishing an unredacted asset is a bug,
   not a shortcut.

Additional standing rules:

- Sharing is **opt-in**: every `publish` target must be named explicitly on the
  command line. There is no default upload destination.
- Redaction is **reviewable**: the pipeline keeps a local report of what was
  masked so the user can audit it before anything is published.
- The API key never appears in logs, error messages or serialized output —
  the AI client masks the active credential itself before any custom redaction.

---

## Commands

Slash command for Claude Code / Codex: `/smw` — defined in
[`skill/commands/smw.md`](commands/smw.md).

| Command | What it does |
| --- | --- |
| `show-my-work doctor` | Verifies install, browser, OCR and `gh` availability. Run this first. |
| `show-my-work screenshot --url <url>` | Captures a page, redacts PII locally (OCR + opaque overlay), writes the report. Local only. |
| `show-my-work video --url <url>` | Records a page as WebM. Videos are not auto-redacted; publishing one requires `--ack-unredacted-video`. |
| `show-my-work publish --dir <dir> --base-url <https-url>` | Builds the markdown proof body (links only) and posts it to GitHub when `--repo owner/name --issue N` is given. |
| `show-my-work serve --dir <dir>` | Serves the artifacts directory on `127.0.0.1` for local review. |

The `/smw` slash command is a thin wrapper over the same `show-my-work` binary;
it routes its argument to the matching subcommand, so
`/smw screenshot --url http://localhost:3000` runs
`show-my-work screenshot --url http://localhost:3000`.

---

## Environment setup

The visual proof pipeline is fully local; only the optional AI-assisted steps
(redaction review, captioning) call a model, and they only run when a key is
configured **and** consent is granted. Copy the example file and fill in what
you need:

```bash
cp .env.example .env
```

```dotenv
# AI captioning / redaction review (optional — everything else works without it)
OPENAI_API_KEY=sk-your-key-here

# OpenAI-compatible endpoint override (self-hosted gateways, proxies, etc.)
# Default: https://api.openai.com/v1
OPENAI_BASE_URL=https://api.openai.com/v1

# Model id for the AI steps. Default: gpt-6
SMW_MODEL=gpt-6

# Where capture artifacts are written. Default: .show-my-work
SMW_OUTPUT_DIR=.show-my-work
```

Notes:

- `OPENAI_API_KEY` is read by the AI client; the base URL, model and output
  directory fall back to the defaults shown above when unset.
- `.env` is gitignored — never commit a real key. `.env.example` documents the
  variables without values.
- No key, no problem: capture, redact, render and publish all work offline.
- Run `show-my-work doctor` after setup to confirm the environment resolves.

## Installing for Claude Code / Codex

1. From the repository root: `npm install && npm link` — this installs the
   `show-my-work` bin.
2. Copy or symlink this `skill/` directory into your agent's skills folder
   (for Claude Code: `~/.claude/skills/show-my-work`, for Codex: the
   configured skills path).
3. Restart the agent and run `/smw doctor` (or `show-my-work doctor`) to verify
   the bin resolves and the env is configured.

## Layout

- `skill/SKILL.md` — this file: rules, command reference, env setup.
- `skill/commands/smw.md` — the `/smw` slash command definition.
- `src/skill/manifest.js` — machine-readable manifest (files, commands, rules,
  env vars) used by tooling and tests.
