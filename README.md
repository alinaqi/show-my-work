# show-my-work — agentic visual proof (skill for Claude Code / Codex)

Turn an agentic coding session into **shareable visual proof**:
**capture → redact → render → publish**, with privacy enforced by the runtime,
not by politeness.

```
show-my-work screenshot --url http://localhost:3000 --out dist/proof
show-my-work publish  --dir dist/proof --base-url https://<your-artifact-host>/runs/1 \
                      --repo owner/repo --issue 42
```

## What it does

1. **Capture** — a real headless Chrome (playwright-core) screenshots or
   records the page you name. `http(s)` URLs and local files only.
2. **Redact** — before anything is written into the report, the screenshot is
   processed locally: tesseract OCR reads the words, a deterministic detector
   finds PII (emails, tokens, API keys, IPs, phone-like numbers), and each hit
   is covered by an **opaque black box labeled `REDACTED:TYPE`** — replaced
   pixels, not a blur. Raw captures are deleted unless `--keep-raw` is passed.
3. **Render** — a self-contained `index.html` report links the sanitized
   artifacts (no embedded bytes, no base64) and lists the redaction manifest.
4. **Publish** — `publish` builds a markdown proof body with **links only**
   (never attachments) and can post it to a GitHub issue/PR via the `gh` CLI.
   `serve` exposes the artifacts on `127.0.0.1` for local review.

Videos are **not** auto-redacted (frame-by-frame redaction is out of scope), so
publishing one requires the explicit `--ack-unredacted-video` acknowledgement.

## Install

```sh
git clone <this repo> && cd show-my-work
npm install
npm link          # puts `show-my-work` (and `smw`) on your PATH
show-my-work doctor
```

Then register it with your agent:

- **Claude Code (plugin/mod)**: `claude plugin install alinaqi/show-my-work`
  — adds the `/smw` slash command and the skill. Or from a local clone:
  `claude plugin install .`
- **Claude Code (skill only)**: copy or symlink `skill/` to
  `~/.claude/skills/show-my-work/`
- **Codex**: work in a clone (Codex reads `AGENTS.md` at the repo root
  automatically); optionally symlink `skill/` into `~/.codex/skills/`
- **Any agent**: point it at `AGENTS.md`, or just use the CLI directly

Full per-agent instructions: [docs/agent-setup.md](docs/agent-setup.md).
The skill is spec-compliant with the [Agent Skills
format](https://agentskills.io/specification) (frontmatter, `references/`,
`scripts/`), and the plugin follows the official Claude Code plugin layout
(`.claude-plugin/plugin.json` + `commands/`).

## Commands

| Command | What it does |
| --- | --- |
| `show-my-work doctor` | Checks node, browser, tesseract, `gh`, AI key. Run first. |
| `show-my-work screenshot --url <url> [--out dir] [--name n] [--selector css] [--viewport WxH] [--no-ocr] [--keep-raw]` | Capture + redact + report. |
| `show-my-work video --url <url> [--duration-ms n] [--ack-unredacted-video]` | Record WebM (200–60000 ms). |
| `show-my-work publish --dir <dir> --base-url <https-url> [--repo owner/name --issue N]` | Build proof markdown; post to GitHub when repo+issue given. |
| `show-my-work serve [--dir dir] [--port n]` | Serve artifacts on `127.0.0.1`. |

`smw` is an alias for `show-my-work`.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `SHOW_MY_WORK_CHROME_PATH` | Path to a Chrome/Chromium executable (auto-detected otherwise). |
| `SHOW_MY_WORK_FFMPEG_PATH` | Path to an ffmpeg binary (used to render WebM recordings). |
| `OPENAI_API_KEY` | Optional key for the consent-gated AI client (GPT-6 default model). Not required for capture/redact/publish. |
| `SHOW_MY_WORK_INPUT_PATH` / `SHOW_MY_WORK_INPUT_GLOB` / `SHOW_MY_WORK_REDACT_PRESETS` / `SHOW_MY_WORK_REDACT_BLUR_STRENGTH` / `SHOW_MY_WORK_RENDER_TEMPLATE` / `SHOW_MY_WORK_RENDER_WIDTH` / `SHOW_MY_WORK_PUBLISH_URL` / `SHOW_MY_WORK_PUBLISH_DIR` | Config-module overrides (see `src/config.js`). |

## Privacy model

- **Local by default.** No network access except the explicit `publish` step,
  which posts markdown **links** via the `gh` CLI — never file bytes.
- **Redaction before publish, structurally.** The pipeline only ever shows the
  sanitized artifact to the report and the publishers; raw captures live in a
  private `.raw/` staging dir and are deleted after redaction.
- **AI is consent-gated.** The AI client (`src/ai/client.js`) refuses every
  request until explicit consent is granted, masks the active API key itself,
  and redacts prompts before logging. Keys are read from the environment and
  never appear in logs, errors or serialized output.
- **Auditable.** Every run records a redaction manifest (types + pixel boxes,
  never the underlying text) that is shown in the report.

## Development

```sh
npm test          # vitest unit + integration suite (includes real-browser captures)
npm run e2e       # full local workflow: fixture page → redact → report → serve
```

Step-by-step usage is in [docs/usage.md](docs/usage.md).

Project layout:

- `src/capture/` — playwright-core capture engine (screenshot, video)
- `src/redact/` — text PII detector, log-stream filter, OCR, pixel redaction
- `src/render/` — HTML report renderer + local artifact server
- `src/publish/` — GitHub publisher (gh CLI, links-only markdown)
- `src/ai/` — consent-gated GPT-6 client (OpenAI-compatible endpoint)
- `src/pipeline.js`, `src/cli.js` — workflow orchestration and the CLI
- `skill/` — Claude Code / Codex skill package and `/smw` slash command
