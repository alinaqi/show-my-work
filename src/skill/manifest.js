// Machine-readable manifest for the show-my-work skill package (P-011).
//
// This module is the single source of truth that tooling and tests use to
// verify the skill package: which files ship, which slash commands exist, which
// agent rules are mandatory, and which environment variables the CLI reads.
// Keep it in sync with skill/SKILL.md — test/skill.test.js enforces that the
// listed files exist on disk and that the bin names match package.json.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json');

const binName = pkg.bin && typeof pkg.bin === 'object' ? Object.keys(pkg.bin)[0] : null;
const binTarget = pkg.bin?.[binName] ?? null;

/** Files that make up the skill package, relative to the repo root. */
export const files = Object.freeze([
  { path: 'skill/SKILL.md', role: 'skill' },
  { path: 'skill/commands/smw.md', role: 'command' },
]);

/** Slash commands the agent can invoke. */
export const commands = Object.freeze([
  { name: 'smw', path: 'skill/commands/smw.md', bin: binName },
]);

/** The two non-negotiable agent rules. Wording mirrors SKILL.md. */
export const rules = Object.freeze([
  {
    id: 'no-pixels-off-machine-without-consent',
    statement: 'Never send pixels off-machine without consent.',
    severity: 'blocker',
  },
  {
    id: 'redact-before-publish',
    statement: 'Always redact before publish.',
    severity: 'blocker',
  },
]);

/** Environment variables the CLI and skill document. */
export const env = Object.freeze([
  {
    name: 'OPENAI_API_KEY',
    required: false,
    description: 'API key for optional AI-assisted steps (redaction review, captioning).',
  },
  {
    name: 'OPENAI_BASE_URL',
    required: false,
    default: 'https://api.openai.com/v1',
    description: 'OpenAI-compatible endpoint override.',
  },
  {
    name: 'SMW_MODEL',
    required: false,
    default: 'gpt-6',
    description: 'Model id used for the AI-assisted steps.',
  },
  {
    name: 'SMW_OUTPUT_DIR',
    required: false,
    default: '.show-my-work',
    description: 'Directory where capture artifacts are written.',
  },
]);

/** Pipeline stages, in execution order. */
export const stages = Object.freeze(['capture', 'redact', 'render', 'publish']);

export const skillManifest = Object.freeze({
  name: pkg.name,
  version: pkg.version,
  description: 'Agentic visual-proof skill: capture, redact, render, publish.',
  skillPath: 'skill/SKILL.md',
  bin: binName,
  binTarget,
  files,
  commands,
  rules,
  env,
  stages,
});

export default skillManifest;
