import { readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';

describe('README.md', () => {
  const content = readFileSync('README.md', 'utf-8');
  it('has a top‑level title', () => {
    expect(content).toMatch(/^# show-my-work/im);
  });
  it('describes the pipeline capture → redact → render → publish', () => {
    for (const stage of ['Capture', 'Redact', 'Render', 'Publish']) {
      expect(content).toContain(stage);
    }
  });
  it('lists the AI environment key as optional', () => {
    expect(content).toMatch(/OPENAI_API_KEY/);
    expect(content).toMatch(/optional/i);
  });
  it('links to usage documentation', () => {
    expect(content).toContain('docs/usage.md');
  });
  it('documents the CLI commands', () => {
    expect(content).toContain('show-my-work screenshot');
    expect(content).toContain('show-my-work publish');
    expect(content).toContain('show-my-work doctor');
  });
  it('documents the skill install for Claude Code / Codex', () => {
    expect(content).toMatch(/Claude Code/);
    expect(content).toContain('~/.claude/skills/show-my-work');
  });
  it('documents the privacy model', () => {
    expect(content).toMatch(/privacy model/i);
    expect(content).toMatch(/consent/i);
  });
});
