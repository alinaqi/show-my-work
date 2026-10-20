import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// ---------------------------------------------------------------------------
// P-023: coding-agent instructions. AGENTS.md is read automatically by Codex
// (and other agents); it must teach the workflow, the two privacy rules, and
// where each install shape lives.
// ---------------------------------------------------------------------------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(path.join(root, ...p), 'utf8');

describe('AGENTS.md', () => {
  const agents = read('AGENTS.md');

  it('exists at the repo root and opens with a heading', () => {
    expect(agents.startsWith('# AGENTS.md')).toBe(true);
    expect(agents.length).toBeGreaterThan(500);
  });

  it('states the pipeline capture → redact → render → publish', () => {
    const lower = agents.toLowerCase();
    const c = lower.indexOf('capture');
    const r = lower.indexOf('redact', c);
    const rd = lower.indexOf('render', r);
    const p = lower.indexOf('publish', rd);
    expect(c).toBeGreaterThanOrEqual(0);
    expect(r).toBeGreaterThan(c);
    expect(rd).toBeGreaterThan(r);
    expect(p).toBeGreaterThan(rd);
  });

  it('carries both mandatory privacy rules verbatim', () => {
    const lower = agents.toLowerCase();
    expect(lower).toContain('never send pixels off-machine without consent');
    expect(lower).toContain('always redact before publish');
  });

  it('documents the doctor-first workflow', () => {
    expect(agents).toContain('show-my-work doctor');
    expect(agents.indexOf('doctor')).toBeLessThan(agents.indexOf('screenshot --url'));
  });

  it('documents every CLI subcommand', () => {
    for (const sub of ['doctor', 'screenshot', 'video', 'serve', 'publish']) {
      expect(agents).toContain(`show-my-work ${sub}`);
    }
  });

  it('covers the video acknowledgement gate', () => {
    expect(agents).toContain('--ack-unredacted-video');
  });

  it('points at the install shapes for Claude Code and Codex', () => {
    expect(agents).toContain('~/.claude/skills/show-my-work');
    expect(agents).toContain('~/.codex/skills/show-my-work');
    expect(agents).toContain('claude plugin install');
    expect(agents).toContain('docs/agent-setup.md');
  });

  it('documents the development workflow for agents maintaining this repo', () => {
    expect(agents).toContain('npm test');
    expect(agents).toContain('npm run e2e');
  });
});

describe('docs/agent-setup.md', () => {
  const setup = read('docs', 'agent-setup.md');

  it('documents all three install shapes', () => {
    expect(setup).toContain('Agent Skill');
    expect(setup).toContain('Claude Code plugin');
    expect(setup).toContain('Plain CLI');
  });

  it('gives a copy-paste install for Claude Code', () => {
    expect(setup).toContain('claude plugin install alinaqi/show-my-work');
    expect(setup).toContain('~/.claude/skills');
  });

  it('gives a copy-paste install for Codex', () => {
    expect(setup).toContain('~/.codex/skills');
    expect(setup).toContain('AGENTS.md');
  });

  it('explains the verification step', () => {
    expect(setup).toContain('show-my-work doctor');
  });
});
