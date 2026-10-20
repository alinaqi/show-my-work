import { readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';

describe('README.md', () => {
  const content = readFileSync('README.md', 'utf-8');
  it('has a top‑level title', () => {
    expect(content).toMatch(/^# Show My Work/i);
  });
  it('contains a Setup section', () => {
    expect(content).toContain('## Setup');
  });
  it('lists the AI environment key', () => {
    expect(content).toMatch(/OPENAI_API_KEY/);
  });
  it('links to usage documentation', () => {
    expect(content).toContain('docs/usage.md');
  });
  it('mentions CI test command', () => {
    expect(content).toContain('## CI');
  });
});
