# Agent setup — Claude Code, Codex, and generic agents

`show-my-work` ships in three installable shapes, all driven by the same CLI:

1. **Agent Skill** (`skill/`) — the agentskills.io format, works with Claude
   Code, Codex, and any client that implements the Agent Skills spec.
2. **Claude Code plugin ("mod")** (`.claude-plugin/` + `.claude/commands/`) —
   adds the `/smw` slash command and bundles the skill.
3. **Plain CLI** — `npm install && npm link`, usable by any agent or human.

## 1. Claude Code

### Option A: install the plugin (adds `/smw`)

```bash
# from the marketplace (this repo)
claude plugin install alinaqi/show-my-work

# or from a local clone
git clone https://github.com/alinaqi/show-my-work.git
cd show-my-work
claude plugin install .
```

The plugin provides the `/smw` slash command and the skill.

### Option B: install just the skill

```bash
mkdir -p ~/.claude/skills
cp -r skill/ ~/.claude/skills/show-my-work/
# or, to track a clone:
ln -s "$(pwd)/skill" ~/.claude/skills/show-my-work
```

Claude Code discovers `~/.claude/skills/show-my-work/SKILL.md` (the
frontmatter `name` must match the directory name — it does).

### Verify

```bash
claude        # start a session
> /smw doctor
```

## 2. Codex

Codex reads `AGENTS.md` at the repo root automatically, so simply work in a
clone of this repository and invoke the CLI:

```bash
git clone https://github.com/alinaqi/show-my-work.git
cd show-my-work
npm install && npm link
show-my-work doctor
```

Optionally expose the skill to Codex as well:

```bash
mkdir -p ~/.codex/skills
ln -s "$(pwd)/skill" ~/.codex/skills/show-my-work
```

## 3. Any other agent (or none)

The skill format is client-agnostic. Point your agent at `skill/SKILL.md`,
or skip the skill layer entirely and use the binary:

```bash
show-my-work screenshot --url http://localhost:3000
show-my-work serve --dir .show-my-work
```

## One-time environment check

```bash
show-my-work doctor
```

- `browser:` must resolve to a Chrome/Chromium (set
  `SHOW_MY_WORK_CHROME_PATH` if it is somewhere unusual).
- `ocr:` / `gh:` / `api key:` are optional capabilities — the doctor output
  says exactly what each enables or disables.

## What each install shape contains

| Path | Format | Contents |
|---|---|---|
| `skill/SKILL.md` | agentskills.io frontmatter | name, description, rules, workflow |
| `skill/references/REFERENCE.md` | spec `references/` | full CLI flag reference |
| `skill/scripts/install.mjs` | spec `scripts/` | `npm install && npm link` helper |
| `skill/commands/smw.md` | slash command | `/smw` for clients that read it |
| `.claude-plugin/plugin.json` | Claude Code plugin manifest | name/version/author |
| `.claude-plugin/marketplace.json` | Claude Code marketplace | repo listing |
| `.claude/commands/smw.md` | Claude Code command | `/smw` when installed as a plugin |
| `AGENTS.md` | agent instructions | repo-root instructions for any agent |
