# Usage Guide

The full workflow, as an agent or a human would run it.

## 0. Preflight

```sh
show-my-work doctor
```

Checks: node version, Chrome/Chromium availability (needed for capture),
tesseract (needed for image PII detection), the `gh` CLI (needed only for
GitHub publishing) and whether `OPENAI_API_KEY` is set (optional).

## 1. Capture a screenshot

```sh
show-my-work screenshot --url http://localhost:3000/checkout \
  --out dist/proof --name checkout --title "Checkout proof"
```

What happens:

1. Headless Chrome loads the page (http(s) URL or a local HTML file).
2. tesseract OCR reads the words on the page.
3. A deterministic detector flags PII: emails, API keys/tokens, IPv4
   addresses, phone-like numbers, and `label: secret` pairs.
4. Each hit is covered by an opaque black box labeled `REDACTED:TYPE`
   (pixels replaced, not blurred). The redaction manifest records types and
   boxes — never the sensitive text.
5. `dist/proof/checkout.sanitized.png` and `dist/proof/index.html` are
   written. The raw capture (`dist/proof/.raw/checkout.png`) is deleted
   unless `--keep-raw` is passed.

Useful flags: `--selector <css>` (capture one element), `--viewport 1280x720`,
`--no-ocr` (skip image PII detection), `--summary "…"`.

## 2. Record a video

```sh
show-my-work video --url http://localhost:3000 --out dist/proof --duration-ms 5000 --ack-unredacted-video
```

Videos cannot be redacted frame-by-frame, so publishing one always requires
the explicit `--ack-unredacted-video` acknowledgement — the command refuses to
run without it rather than silently sharing an unredacted recording.

## 3. Review locally

```sh
show-my-work serve --dir dist/proof --port 4173
```

Serves the report at `http://127.0.0.1:4173/` (binds loopback only). The
report lists every artifact, its redaction count, and links to the sanitized
files.

## 4. Publish

```sh
# Build the markdown proof body (links only) without posting:
show-my-work publish --dir dist/proof --base-url https://<artifact-host>/runs/42

# Build AND post it to a GitHub issue or PR (needs the gh CLI, authenticated):
show-my-work publish --dir dist/proof --base-url https://<artifact-host>/runs/42 \
  --repo acme/app --issue 128 --title "Checkout proof" --summary "Flow verified end to end."
```

The proof body is written to `dist/proof/proof-comment.md`. Artifacts are
posted strictly as markdown links — never attachments, embeds, base64 or
`data:` URIs. The `--base-url` is the https location where your artifacts are
hosted (any static host); nothing is uploaded by this command itself.

## AI-assisted steps (optional)

`src/ai/client.js` provides a consent-gated GPT-6 client over an
OpenAI-compatible endpoint. It is deliberately NOT part of the default
pipeline: every request requires explicit consent, the active API key is
masked by the client before any logging, and prompts are redacted before they
reach the endpoint. Set `OPENAI_API_KEY` when you need it; everything else
works fully offline.

## Config module

`src/config.js` validates and merges `input` / `redact` / `render` / `publish`
options from defaults, environment and explicit options (in that order). See
`test/config.test.js` for the accepted shapes.
