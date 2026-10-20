import { readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';

describe('README.md', () => {
  const content = readFileSync('README.md', 'utf-8');
  it('has a top‑level title', () => {
    expect(content).toMatch(/^# Show My Work - Agentic Visual-Proof Skill/);
  });
  it('contains a Setup section', () => {
    expect(content).toContain('## Setup');
  });
  it('lists required environment keys', () => {
    expect(content).toMatch(/CAPTURE_KEY/);
    expect(content).toMatch(/RENDER_KEY/);
    expect(content).toMatch(/PUBLISH_KEY/);
  });
  it('links to usage documentation', () => {
    expect(content).toContain('docs/usage.md');
  });
  it('provides skill installation instructions', () => {
    expect(content).toContain('Skill Install');
  });
  it('mentions CI test command', () => {
    expect(content).toContain('## CI');
  });
});
