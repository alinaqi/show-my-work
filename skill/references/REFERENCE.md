# show-my-work CLI reference

Every stage is a subcommand of the `show-my-work` binary (alias `smw`).
All commands are local-first: nothing leaves the machine unless a publish
target is explicitly named.

## `doctor`

```
show-my-work doctor
```

Verifies the environment and prints one line per capability:

- `node:` — runtime version
- `browser:` — resolved Chrome/Chromium path (or MISSING + how to fix)
- `ocr:` — tesseract availability (unavailable disables OCR redaction only)
- `gh:` — GitHub CLI version (missing disables GitHub publishing only)
- `api key:` — whether `OPENAI_API_KEY` is set (optional everywhere)

Exits non-zero only when the browser is missing (nothing else is fatal).

## `screenshot`

```
show-my-work screenshot --url <url> [options]
```

| Flag | Default | Meaning |
|---|---|---|
| `--url` | (required) | `http(s)` URL or a path to an existing local file |
| `--out <dir>` | `SMW_OUTPUT_DIR` or `.show-my-work` | output directory |
| `--name <name>` | `screenshot` | artifact basename |
| `--selector <css>` | full page | capture only this element |
| `--viewport WxH` | `1280x720` | browser viewport |
| `--no-ocr` | OCR on | skip OCR-based image redaction (deterministic text redaction still runs) |
| `--keep-raw` | raw deleted | keep the unredacted original on disk |
| `--title <t>` | `Visual proof` | report title |
| `--summary <s>` | — | report summary line |

Behavior: capture → redact → write `index.html` report + sanitized PNG +
redaction manifest. Raw capture is deleted unless `--keep-raw`.

## `video`

```
show-my-work video --url <url> [--duration-ms N] [--out <dir>] [--name <name>]
```

Records a WebM screencast of the page. Videos are **not** auto-redacted:
publishing one requires `--ack-unredacted-video` on the publish step, after
the user has reviewed the recording.

## `publish`

```
show-my-work publish --dir <dir> --base-url <https-url> \
  [--repo owner/name --issue N] [--title <t>] [--ack-unredacted-video]
```

- Builds a **links-only** markdown proof body (never attachments, never
  embedded base64).
- With `--repo`/`--issue`, posts it as a comment via the `gh` CLI.
- Requires `--base-url`: the HTTPS host the artifacts were uploaded to.
  The CLI never uploads anywhere itself — that step stays in the user's
  control (or the agent's, with the user's explicit choice of destination).

## `serve`

```
show-my-work serve --dir <dir> [--port N]
```

Serves the artifact directory on `127.0.0.1` for local review. Read-only,
loopback only, `no-store` caching.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | a stage failed (message names the stage) |
| 2 | invalid usage (missing/unknown flags) |

Stage failures include `NO_BROWSER`, `INVALID_URL`, `SELECTOR_NOT_FOUND`,
`SAME_PATH`, `OCR_UNAVAILABLE`, consent errors, and `gh` failures — each
message says what to do next.
