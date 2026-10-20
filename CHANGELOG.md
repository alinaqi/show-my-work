# Changelog

## 0.1.0

- Initial release of the Agentic Visual-Proof skill.
- Capture engine: playwright-core screenshots (full page or CSS selector) and
  WebM recordings against a real headless Chrome.
- Redaction: deterministic text PII detector, log-stream filter, local
  tesseract OCR, and opaque pixel overlay with `REDACTED:TYPE` labels.
- Renderer: self-contained HTML report linking sanitized artifacts only.
- Publishers: local artifact server (loopback) and GitHub issue/PR comments
  via the `gh` CLI — markdown links only, never attachments.
- CLI: `show-my-work doctor | screenshot | video | publish | serve` plus the
  `smw` alias.
- Skill package: `skill/SKILL.md`, `/smw` slash command, machine-readable
  manifest.
- AI: consent-gated GPT-6 client over an OpenAI-compatible endpoint; not part
  of the default pipeline.
