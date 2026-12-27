# agents-kit — portable subagent orchestration framework

A standalone, zero-dependency installer + template for the `.agents/` subagent
orchestration framework used by RubPhone Trade. Drop it into **any** project
(Node/TypeScript, Python, Go, docs-only…) to get:

- **Roster as code** — `.agents/subagents/project.ts` (`defineProject`) + one `defineSubagent` file per agent, validated by `npm run agents:plan` (duplicate ids, bad deps, ownership overlap, wave mismatch).
- **Waves + exclusive ownership** — one writer per path pattern, hard/contract dependencies, exit gates between waves, lead-writer + helpers hierarchy.
- **Checkpoints + state** — `.agents/state/status.json` and per-agent checkpoints so work survives compaction, rate limits and restarts.
- **Self-learning memory** — `.agents/memory/project-profile.md` + append-only `.agents/memory/<agent-id>.md`; `npm run agents:learn -- <id> "<lesson>"`; resume briefs embed memory excerpts.
- **Cold-start resume** — `npm run agents:resume [-- <id>]` prints everything a fresh session needs.
- **HR / QA loop** — `hr` agent sources the leanest least-privilege specialist when no owner fits; `qa-verifier` owns tests, gates and the QA report. Sanitized `.opencode/agents/{hr,research,fetch}.md` + a `subagent-orchestrator` OpenCode skill are included.
- **Project pruning** — `npm run agents:prune` (dry-run by default) archives old completed-agent checkpoints + old completed/lost sessions under `.agents/state/archive/<timestamp>/` with sha256 manifest, replaces checkpoints with compact restore stubs, and optionally archives old reports or removes old clean merged git worktrees. Active/pending/blocked/unknown state always refuses (exit 2); never touches memory, contracts, roster, skills, tools or git history.

## Requirements

- Node.js **>= 20** (for `subagents/setup.mjs` and `agents-learn.ts`)
- `tsx` in the target project to run the TypeScript engine/CLI — setup installs it as a devDependency automatically when missing (skip with `--skip-install`)
- Optional: OpenCode (for `.opencode/agents/*` harness agents and the skill)

## Quickstart — one command

Run this **inside the target project** (its current directory becomes the target):

```bash
# npm <= 11
npx github:it-rps/agents-kit

# npm >= 12 blocks git dependencies by default — allow this one explicitly:
npx --allow-git=all github:it-rps/agents-kit
```

It copies the framework into `.agents/` + `.opencode/`, patches `package.json`
scripts and `.gitignore`, installs `tsx` as a devDependency with the
lockfile-detected package manager (`npm`/`pnpm`/`yarn`/`bun`), and runs
`agents:plan` — all in one go. No `package.json` in the target (e.g. Python,
Go, docs-only) is fine: `tsx` installation and script patching are skipped
with a warning.

To target a different directory (or name the project):

```bash
npx --allow-git=all github:it-rps/agents-kit --target ../my-app --name "My App"
```

From a local clone of this kit:

```bash
node subagents/setup.mjs --target ../my-app --name "My App"
```

Flags:

| Flag | Meaning |
|---|---|
| `--target <dir>` | Target project directory (default: current directory; created if missing) |
| `--name "<name>"` | Project name in headers/plan (default: target folder basename) |
| `--force` | Overwrite existing framework files (package.json scripts are only added when missing; `.gitignore` only appends missing entries) |
| `--dry-run` | List what would be created/overwritten/patched/installed without writing or installing anything |
| `--skip-install` | Do not install `tsx` as a devDependency |
| `--help` | Show usage |

If you prefer a global command, link the bin (`npm link` in this folder) and run:

```bash
agents-kit-setup --target ../my-app
```

### What setup writes

```
<target>/
  .agents/
    README.md               framework guide
    AGENTS.snippet.md       copy-paste governance block for your AGENTS.md (setup never edits AGENTS.md)
    subagents/
      types.ts orchestrator.ts index.ts setup.mjs    generic engine
      project.ts            starter project config ({{PROJECT_NAME}} filled in)
      lead-writer.ts qa-verifier.ts hr.ts            minimal generic roster
    tools/context-usage.mjs agents-learn.ts agents-prune.mjs
    memory/README.md _template.md project-profile.md (generated from a scan of the target)
    state/status.json checkpoints/{README.md,_template.md}
    state/archive/ (created only by agents:prune --apply)
  .opencode/
    agents/{hr,research,fetch}.md
    skills/subagent-orchestrator/SKILL.md
```

It also patches (idempotently) `package.json` scripts — `agents:plan`,
`agents:resume`, `agents:context`, `agents:learn`, `agents:prune`, `agents:setup` — appends
missing local-only `.gitignore` entries (logs, `status.json`, per-agent
checkpoints, `state/archive/`, `.prune.lock`), scans `package.json` + common folders for the starter
`project-profile.md`, and runs `agents:plan` when `node_modules/.bin/tsx`
exists (otherwise prints next steps). Re-running skips existing files unless
`--force`.

Then:

1. Paste `.agents/AGENTS.snippet.md` into your `AGENTS.md`.
2. Edit `.agents/subagents/project.ts` and `.agents/memory/project-profile.md`.
3. Run `npm run agents:plan` → `Roster validation: OK`.

## Customize `project.ts`

All project-specific configuration lives in `.agents/subagents/project.ts`:

- `name`, `orchestrator.name`, `mission`, `principles`, `integrationGates`, `escalationRules`
- `roster` — import each `.agents/subagents/<id>.ts`
- `waves` — every agent in exactly one wave (`agent.wave` must equal the plan wave)
- `contractFile` (normative contract, default `.agents/contracts/ui-contract.md`) and `stateFile` (`.agents/state/status.json`)

Agent definition (`defineSubagent`): `id`, `name`, `wave`, `summary`, `owns`
(exclusive, no overlap), `mustNotTouch`, `dependsOn` (earlier waves only),
`contractDependsOn` (same wave only), `inputs`, `outputs`, `verification`,
`handoff`. The starter roster has `lead-writer` (wave 0, `src/**`),
`qa-verifier` (wave 1, `tests/**` + `e2e/**` + `.agents/reports/**`) and `hr`
(wave 2, on-demand support). Split `src/**` into non-overlapping specialists as
the project grows.

## Daily workflow

```bash
npm run agents:plan                      # validate roster + print waves, ownership map, live status
npm run agents:resume                    # cold-start briefs for every agent (checkpoints + memory)
npm run agents:resume -- qa-verifier     # one agent's brief
npm run agents:learn -- qa-verifier "Run db:reset before e2e."
npm run agents:context -- --all          # optional: OpenCode context-window usage
npm run agents:prune                     # dry-run: list prune candidates (writes nothing)
npm run agents:prune -- --apply          # archive completed checkpoints/sessions after inactivity
npm run agents:setup -- --target ../other --name "Other"
```

1. **Plan** — edit `project.ts` + agent files; `npm run agents:plan` must print `Roster validation: OK`.
2. **Dispatch** — run waves in order; the orchestrator never writes code/docs/config itself (assign, review evidence, run gates, route defects, update `status.json`). Record `sessionID`s in `status.json` + `.agents/state/checkpoints/orchestrator.md`; resume stored sessions first after rate limits/restarts.
3. **Verify** — wave exit gates must be green before the next wave; defects go back to the owning agent.
4. **Learn** — at task completion record durable, timeless lessons with `npm run agents:learn -- <id> "<lesson>"`; update `project-profile.md` when stack/commands/ports change. No secrets, no task status.

## Project pruning (`agents:prune`)

Run pruning **between waves** when no agents are active. Standalone invocation works in any
project (no `package.json` required):

```bash
node .agents/tools/agents-prune.mjs                   # dry-run (default), no lock/writes
node .agents/tools/agents-prune.mjs --apply           # archive old completed state
node .agents/tools/agents-prune.mjs --reports --apply # opt-in: also archive old .agents/reports/**
node .agents/tools/agents-prune.mjs --worktrees --apply --base main   # opt-in: stale/old merged worktrees
node .agents/tools/agents-prune.mjs --restore <archive-id> --apply    # restore files + removed sessions
node .agents/tools/agents-prune.mjs --purge-archive --apply --force --older-than 90d
```

Key flags: `--dry-run` (default), `--apply`, `--state-only` (conflicts with `--worktrees`/`--reports`),
`--worktrees`, `--reports`, `--older-than <dur>` (default `30d`; `s,m,h,d,w`), `--max-checkpoint-size <size>`
(default `1MB`), `--project <dir>`, `--base <ref>` (default `origin/HEAD` → `origin/main` → `main`),
`--force`, `--restore <archive-id>`, `--purge-archive`, `--json`, `-h/--help`.

What it archives/prunes:

- **Checkpoints:** completed-agent `<id>.md` files (and orphan checkpoints older than cutoff) older
  than cutoff or larger than `--max-checkpoint-size` are copied into
  `.agents/state/archive/<UTC-timestamp>/` and atomically replaced by a compact stub with agent,
  final status, sessionID, archive path, sha256, original size and restore command. `orchestrator.md`
  is archived only when all agents are completed and it is older than cutoff. Active/pending/blocked/
  unknown agents are always kept.
- **Sessions:** only `status.json` entries with state `completed`/`lost` older than cutoff are removed;
  every other field/session is preserved verbatim and the rewrite is atomic. The original
  `status.json` is backed up in the archive manifest.
- **Reports (opt-in `--reports`):** old files under `.agents/reports/**` (excluding `README.md` and
  `logs/**`) are archived and replaced by a `<file>.archived` pointer stub.
- **Worktrees (opt-in `--worktrees`):** runs `git worktree prune` for missing/prunable metadata and
  removes old, clean, merged linked worktrees with `git worktree remove` (no `--force`); locked, dirty,
  unmerged, recent or main/current worktrees are kept and branch refs are never deleted.

Safety: a lock file `.agents/state/.prune.lock` is created exclusively on `--apply` and removed in
`finally` (stale after 15 min or dead same-host pid; break only with `--force`). Apply refuses with
exit `2` while any agent is `running`/`in_progress`/`blocked`/`pending`/unknown, any session state is
active-ish/recent, a live lock exists, `status.json` is malformed, or a restore target conflicts.
Active-ish records older than cutoff are reported `STALE` and still refuse unless `--force`; those
records are never removed and `--force` never bypasses a live lock, active files, dirty/unmerged
worktrees or the denylist. Memory, contracts, roster/subagent definitions, skills, tools, docs,
README/template files, `.agents/reports/logs/**` and git history/branches are never touched; symlinks
are skipped. Archives are kept forever unless explicitly purged with `--purge-archive --apply --force
--older-than <dur>`. Exit codes: `0` success/dry-run/clean/help; `1` usage/config error or partial
failure (manifest path printed); `2` safety refusal. A second dry-run after pruning reports zero
candidates.

## Memory / self-learning

- `.agents/memory/project-profile.md` — shared project facts (stack, commands, structure, ports, non-secret test accounts, domain rules).
- `.agents/memory/<agent-id>.md` — append-only timestamped lessons (`- YYYY-MM-DD: lesson`).
- `npm run agents:learn -- <agent-id> "<lesson>"` validates the id against the roster, creates the file with a short header if missing, appends the bullet and prints the path.
- Resume briefs embed the last 40 lines / 4000 chars of the project profile and the agent's memory; `agents:plan` shows `Memory: .agents/memory (N files, project-profile present|missing)`.

## OpenCode skill & harness agents

- Skill: `.opencode/skills/subagent-orchestrator/SKILL.md` — tells OpenCode when/how to install the kit and run the plan/resume/learn workflow.
- Harness agents: `.opencode/agents/hr.md` (agent recruiter, least-privilege specialist creation), `research.md` (read-only web research), `fetch.md` (read-only explicit URL fetching). `research`/`fetch` are harness-only, not roster entries.
- Verify discovery from the target repo root: `opencode api get /api/agent -H "x-opencode-directory: $(pwd)"`.

## How it relates to rubphone-trade

This kit is extracted from the orchestration framework in the
`rubphone-trade` repo (`.agents/subagents/**`, `.agents/tools/**`,
`.agents/memory/**`, `.opencode/agents/**`, `.opencode/skills/**`). The repo
keeps the same engine with its own `project.ts` (10 agents, waves 0–5) and
`.agents/templates/starter/**` as the template source; `setup.mjs` detects its
layout automatically (`../templates/starter` in-repo, `../template` in the
kit). Project-specific content from rubphone-trade (roster, stack details,
demo accounts, domain rules) is not part of the generic starter — only the
engine, sanitized harness agents, and generic guides.
