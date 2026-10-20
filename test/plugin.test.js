import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// ---------------------------------------------------------------------------
// P-022: Claude Code plugin package ("mod") contract, following the format
// used by anthropics/claude-code's own plugins:
//   .claude-plugin/plugin.json  — plugin manifest
//   .claude-plugin/marketplace.json — repo marketplace entry
//   .claude/commands/*.md       — slash commands
// ---------------------------------------------------------------------------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(path.join(root, ...p), 'utf8');
const readJson = (...p) => JSON.parse(read(...p));

describe('Claude Code plugin: .claude-plugin/plugin.json', () => {
  const plugin = readJson('.claude-plugin', 'plugin.json');

  it('declares the required manifest fields', () => {
    expect(plugin.name).toBe('show-my-work');
    expect(typeof plugin.description).toBe('string');
    expect(plugin.description.length).toBeGreaterThan(20);
    expect(typeof plugin.version).toBe('string');
    expect(/^\d+\.\d+\.\d+/.test(plugin.version)).toBe(true);
    expect(plugin.author).toBeTruthy();
    expect(typeof plugin.author.name).toBe('string');
  });

  it('keeps manifest metadata consistent with package.json', () => {
    const pkg = readJson('package.json');
    expect(plugin.name).toBe(pkg.name);
    expect(plugin.version).toBe(pkg.version);
    expect(plugin.license).toBe(pkg.license ?? 'MIT');
  });
});

describe('Claude Code plugin: marketplace.json', () => {
  const market = readJson('.claude-plugin', 'marketplace.json');

  it('is a valid marketplace listing for this repo', () => {
    expect(market.name).toBe('show-my-work');
    expect(Array.isArray(market.plugins)).toBe(true);
    expect(market.plugins.length).toBeGreaterThan(0);
  });

  it('lists the plugin with a source and the bundled skill', () => {
    const entry = market.plugins[0];
    expect(entry.name).toBe('show-my-work');
    expect(entry.source).toBe('./');
    expect(entry.skills).toContain('./skill');
  });

  it('mirrors the plugin manifest', () => {
    const plugin = readJson('.claude-plugin', 'plugin.json');
    const entry = market.plugins[0];
    expect(entry.name).toBe(plugin.name);
    expect(entry.version).toBe(plugin.version);
    expect(entry.description).toBe(plugin.description);
  });
});

describe('Claude Code plugin: slash commands', () => {
  it('ships the /smw command with frontmatter', () => {
    const cmd = read('.claude', 'commands', 'smw.md');
    expect(cmd.startsWith('---\n')).toBe(true);
    expect(cmd).toMatch(/^description:/m);
    expect(cmd).toMatch(/^argument-hint:/m);
    expect(cmd).toMatch(/^allowed-tools:/m);
    expect(cmd).toContain('show-my-work');
  });

  it('carries both mandatory agent rules at runtime', () => {
    const cmd = read('.claude', 'commands', 'smw.md');
    const lower = cmd.toLowerCase();
    expect(lower).toContain('never send pixels off-machine without consent');
    expect(lower).toContain('always redact before publish');
  });

  it('documents the doctor-first workflow', () => {
    const cmd = read('.claude', 'commands', 'smw.md');
    expect(cmd).toContain('doctor');
    expect(cmd.indexOf('doctor')).toBeLessThan(cmd.indexOf('screenshot --url'));
  });
});

describe('plugin layout matches official conventions', () => {
  it('keeps command files where Claude Code discovers them', () => {
    expect(existsSync(path.join(root, '.claude', 'commands', 'smw.md'))).toBe(true);
    expect(existsSync(path.join(root, '.claude-plugin', 'plugin.json'))).toBe(true);
  });

  it('references the skill package from the marketplace', () => {
    expect(existsSync(path.join(root, 'skill', 'SKILL.md'))).toBe(true);
  });
});
