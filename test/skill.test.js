import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// ---------------------------------------------------------------------------
// P-011: skill package contract. Same assertions the node:test version made,
// run under vitest so `npm test` covers them.
// ---------------------------------------------------------------------------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(path.join(root, ...p), 'utf8');
const readNonEmpty = (...p) => {
  const full = path.join(root, ...p);
  if (!existsSync(full)) throw new Error(`missing file: ${path.join(...p)}`);
  const text = readFileSync(full, 'utf8');
  if (!text.trim()) throw new Error(`empty file: ${path.join(...p)}`);
  return text;
};

const SKILL_PATH = ['skill', 'SKILL.md'];
const COMMAND_PATH = ['skill', 'commands', 'smw.md'];
const MANIFEST_PATH = ['src', 'skill', 'manifest.js'];

const pkg = JSON.parse(read('package.json'));
const binName = pkg.bin && typeof pkg.bin === 'object' ? Object.keys(pkg.bin)[0] : null;
const binTarget = pkg.bin?.[binName] ?? null;

describe('skill package: files exist and parse', () => {
  it('ships skill/SKILL.md as non-empty UTF-8 markdown', () => {
    const text = readNonEmpty(...SKILL_PATH);
    // Agent Skills spec (agentskills.io): YAML frontmatter, then markdown.
    expect(text.startsWith('---\n')).toBe(true);
    expect(text.split('---')[2].trim().startsWith('# ')).toBe(true);
    expect(text.length).toBeGreaterThan(500);
  });

  it('SKILL.md frontmatter follows the agentskills.io spec', () => {
    const text = read(...SKILL_PATH);
    const fm = text.split('---')[1] ?? '';
    const name = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim();
    expect(name).toBe('show-my-work'); // lowercase, hyphens, matches parent dir
    expect(name.length).toBeLessThanOrEqual(64);
    expect(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)).toBe(true);

    const description = /^description:\s*(.+(?:\n(?!\w+:).+)*)$/m.exec(fm)?.[1]?.trim();
    expect(description).toBeTruthy();
    expect(description.length).toBeGreaterThanOrEqual(1);
    expect(description.length).toBeLessThanOrEqual(1024);
    // "what it does" and "when to use it" in the description
    expect(description.toLowerCase()).toMatch(/use when|use the skill/i);

    expect(/^license:/m.test(fm)).toBe(true);
    expect(/^compatibility:/m.test(fm)).toBe(true);
    expect(/^allowed-tools:/m.test(fm)).toBe(true);
    expect(/^metadata:/m.test(fm)).toBe(true);
  });

  it('SKILL.md stays within the recommended 500-line budget', () => {
    const lines = read(...SKILL_PATH).split('\n').length;
    expect(lines).toBeLessThanOrEqual(500);
  });

  it('ships the spec-conventional reference file', () => {
    const ref = readNonEmpty('skill', 'references', 'REFERENCE.md');
    expect(ref).toContain('show-my-work');
    for (const sub of ['doctor', 'screenshot', 'video', 'publish', 'serve']) {
      expect(ref).toContain(`## \`${sub}\``);
    }
  });

  it('ships the install helper script', () => {
    const script = readNonEmpty('skill', 'scripts', 'install.mjs');
    expect(script).toMatch(/npm.*install/);
  });

  it('ships skill/commands/smw.md as non-empty UTF-8 markdown', () => {
    const text = readNonEmpty(...COMMAND_PATH);
    expect(text.trim().length).toBeGreaterThan(200);
  });

  it('loads the manifest as an ES module without throwing', async () => {
    const mod = await import(path.join(root, ...MANIFEST_PATH));
    expect(mod).toBeTruthy();
    expect(typeof mod.skillManifest).toBe('object');
  });
});

describe('SKILL.md: command reference and env setup', () => {
  const skill = read(...SKILL_PATH);

  it('names the package and its purpose in the opening heading', () => {
    expect(skill).toMatch(/^#\s+.*show-my-work/im);
    expect(skill.toLowerCase()).toContain('visual');
  });

  it('documents the pipeline stages capture → redact → render → publish', () => {
    const lower = skill.toLowerCase();
    for (const stage of ['capture', 'redact', 'render', 'publish']) {
      expect(lower).toContain(stage);
    }
    const c = lower.indexOf('capture');
    const r = lower.indexOf('redact', c);
    const rd = lower.indexOf('render', r);
    const p = lower.indexOf('publish', rd);
    expect(c).toBeGreaterThanOrEqual(0);
    expect(r).toBeGreaterThan(c);
    expect(rd).toBeGreaterThan(r);
    expect(p).toBeGreaterThan(rd);
  });

  it('has a dedicated commands section listing the smw slash command', () => {
    expect(skill).toMatch(/^##\s+.*commands?/im);
    expect(skill).toMatch(/\bsmw\b/);
    expect(skill).toContain('skill/commands/smw.md');
  });

  it('describes every subcommand the skill supports', () => {
    for (const sub of ['capture', 'redact', 'render', 'publish', 'doctor']) {
      expect(skill.toLowerCase()).toContain(sub);
    }
  });

  it('documents environment variable setup (OPENAI_API_KEY and friends)', () => {
    expect(skill).toContain('OPENAI_API_KEY');
    expect(skill).toMatch(/\.env(\.example)?/);
  });

  it('gives an explicit, non-empty env setup snippet', () => {
    expect(skill).toMatch(/```[a-z]*\n[\s\S]*OPENAI_API_KEY[\s\S]*?```/);
  });

  it('documents installing and linking the CLI (npm link / npx)', () => {
    expect(skill).toMatch(/npm\s+(install|link)/);
  });
});

describe('agent rules: privacy-first by construction', () => {
  const skill = read(...SKILL_PATH);
  const command = read(...COMMAND_PATH);

  it('states the no-pixels-off-machine rule verbatim in both files', () => {
    const rule = 'Never send pixels off-machine without consent.';
    expect(skill).toContain(rule);
    expect(command).toContain(rule);
  });

  it('states the redact-before-publish rule verbatim in both files', () => {
    const rule = 'Always redact before publish.';
    expect(skill).toContain(rule);
    expect(command).toContain(rule);
  });

  it('documents that consent is per-action and expires with the process', () => {
    expect(skill.toLowerCase()).toMatch(/per-(process|action)/);
  });

  it('documents that publishing targets are explicit, never defaulted', () => {
    expect(skill.toLowerCase()).toMatch(/opt-in|explicitly/);
  });
});

describe('skill/commands/smw.md: slash command contract', () => {
  const command = read(...COMMAND_PATH);

  it('has frontmatter with a description and allowed tools', () => {
    expect(command.startsWith('---')).toBe(true);
    expect(command).toMatch(/^description:/m);
    expect(command).toMatch(/^allowed-tools:/m);
  });

  it('routes to the installed show-my-work binary', () => {
    expect(command).toContain('show-my-work');
  });

  it('documents the doctor preflight step', () => {
    expect(command).toMatch(/doctor/);
  });
});

describe('src/skill/manifest.js: machine-readable contract', () => {
  it('lists exactly the files that ship, all present on disk', async () => {
    const { skillManifest } = await import(path.join(root, ...MANIFEST_PATH));
    for (const file of skillManifest.files) {
      expect(typeof file.path).toBe('string');
      expect(file.path.startsWith('skill/')).toBe(true);
      expect(existsSync(path.join(root, file.path))).toBe(true);
    }
    const paths = skillManifest.files.map((f) => f.path);
    expect(paths).toContain('skill/SKILL.md');
    expect(paths).toContain('skill/commands/smw.md');
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('exposes the command files and the bin name the CLI installs', async () => {
    const { skillManifest } = await import(path.join(root, ...MANIFEST_PATH));
    expect(skillManifest.commands.map((c) => c.path)).toContain('skill/commands/smw.md');
    expect(skillManifest.bin).toBe(binName);
    expect(skillManifest.binTarget).toBe(binTarget);
  });

  it('carries the two mandatory agent rules as machine-readable data', async () => {
    const { skillManifest } = await import(path.join(root, ...MANIFEST_PATH));
    const rules = skillManifest.rules.map((r) => r.id);
    expect(rules).toContain('no-pixels-off-machine-without-consent');
    expect(rules).toContain('redact-before-publish');
  });

  it('manifest metadata stays honest about name and version', async () => {
    const { skillManifest } = await import(path.join(root, ...MANIFEST_PATH));
    expect(skillManifest.name).toBe(pkg.name);
    expect(skillManifest.version).toBe(pkg.version);
  });

  it('documents env vars that the code actually reads', async () => {
    const { skillManifest } = await import(path.join(root, ...MANIFEST_PATH));
    const names = skillManifest.env.map((e) => e.name);
    expect(names).toContain('OPENAI_API_KEY');
    const mod = await import(path.join(root, ...MANIFEST_PATH));
    expect(mod.default).toBe(skillManifest);
  });
});
