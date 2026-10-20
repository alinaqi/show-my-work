import { readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';

describe('CHANGELOG.md', () => {
  const content = readFileSync('CHANGELOG.md', 'utf-8');
  it('contains version 0.1.0', () => {
    expect(content).toMatch(/## 0\.1\.0/);
  });
});
