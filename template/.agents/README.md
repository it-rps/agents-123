# `.agents/` — Portable Subagent Orchestration Framework

Roster-as-code orchestration for OpenCode projects: exclusive file ownership,
verification-gated waves, cold-start checkpoints, and self-learning memory.
Installed into **{{PROJECT_NAME}}** by `npm run agents:setup`.

## Layout

```
.agents/
  subagents/
    types.ts        generic types + defineSubagent / defineProject
    orchestrator.ts generic engine (plan, resume briefs, state, validation, memory excerpts)
    index.ts        barrel exports
    setup.mjs       installer: copy this framework into any project
    project.ts      THIS project's config: name, orchestrator meta, roster, waves, contract/state paths
    <agent-id>.ts   one definition per roster agent
  contracts/        normative contract(s) (default ui-contract.md)
  memory/           self-learning: project-profile.md + <agent-id>.md lessons (append-only)
  state/
    status.json     live machine state (agents, sessions) — git-ignored
    checkpoints/    per-agent checkpoints + orchestrator.md narrative — git-ignored except README/_template
    archive/        pruned originals + manifest.json (created by agents:prune; git-ignored)
    .prune.lock     transient prune lock (git-ignored)
  templates/starter/  starter sources copied by setup.mjs when installing into another project
  AGENTS.snippet.md copy-paste governance block for AGENTS.md
  reports/          QA reports (logs ignored)
.opencode/
  agents/           custom harness agents: hr, research, fetch
  skills/subagent-orchestrator/SKILL.md   OpenCode skill for using this framework
```

## Setup into another project

```bash
node .agents/subagents/setup.mjs --target ../other --name "My App"
# or, from an installed project / standalone kit:
npm run agents:setup -- --target ../other --name "My App"
```

Flags: `--target <dir>` (required), `--name "<Project Name>"` (default: target folder basename), `--force` (overwrite existing files), `--dry-run` (list actions, write nothing), `--help`.

The installer copies the generic engine, starter `project.ts` + agents (`lead-writer`, `qa-verifier`, `hr`), tools (`context-usage.mjs`, `agents-learn.ts`, `agents-prune.mjs`), memory templates, state templates, sanitized `.opencode/agents/{hr,research,fetch}.md` and the skill, patches `package.json` scripts (`agents:plan`, `agents:resume`, `agents:context`, `agents:learn`, `agents:prune`, `agents:setup`), appends `.gitignore` entries (including `.agents/state/archive/` and `.agents/state/.prune.lock`), scans the target (`package.json`, common folders) into `.agents/memory/project-profile.md`, and runs `agents:plan` when `tsx` is available. It never edits the target's `AGENTS.md` — paste `.agents/AGENTS.snippet.md` yourself. The prune tool is plain Node ESM and works standalone (no `package.json` required) via `node .agents/tools/agents-prune.mjs`.

## Customize `project.ts`

`project.ts` is the single project-specific file:

- `name`, `orchestrator.name`, `mission`, `principles`, `integrationGates`, `escalationRules`
- `roster`: import each agent definition from `./<id>.ts`
- `waves`: assign every agent to exactly one wave (`agent.wave` must equal the plan wave)
- `contractFile` / `stateFile` paths

Roster rules enforced by `npm run agents:plan` (`validateRoster`): unique ids, non-empty owns/outputs/verification/handoff, `dependsOn` only on strictly earlier waves, `contractDependsOn` only within the same wave, no ownership overlap (glob `/**` suffix normalized), every agent assigned to a wave.

## Daily workflow

```bash
npm run agents:plan                      # validate + print waves, ownership map, live status
npm run agents:resume                    # cold-start briefs for all agents (incl. memory excerpts)
npm run agents:resume -- qa-verifier     # one agent's brief
npm run agents:learn -- qa-verifier "Run db:reset before e2e; seeded deadlines are 5 minutes."
npm run agents:context -- --all          # context-window usage (OpenCode experimental API)
npm run agents:prune                     # dry-run prune report (writes nothing)
npm run agents:prune -- --apply --older-than 30d
```

1. **Plan** — edit `project.ts` + agent definitions, run `npm run agents:plan` until `Roster validation: OK`.
2. **Dispatch** — start with wave 0; hand each subagent the resume brief or a task brief with explicit scope, ownership and verification. Record `sessionID`s in `.agents/state/status.json` and your checkpoint.
3. **Verify** — run the wave exit gates yourself; route failures to the owning agent and re-run.
4. **Learn** — at task completion, record durable lessons with `npm run agents:learn -- <id> "<lesson>"` and update `memory/project-profile.md` when stack/commands change.
5. **Recover** — after compaction/restart read `status.json` + checkpoints + memory, then resume stored sessions first via `subagent({ sessionID })`.

## Ownership & waves

- Each path has at most one writer (`owns`); everything else is read-only. Use `mustNotTouch` to call out shared core files explicitly.
- Hard dependencies (`dependsOn`) must point to earlier waves; same-wave interface dependencies use `contractDependsOn` against the frozen contract.
- On-demand roles (e.g. `hr`) sit in their own later wave and are dispatched whenever needed — they are not gated by delivery waves.
- `hr` agent: audits existing agents (roster, `.opencode/agents/`, built-ins), recommends an existing fit or creates the leanest least-privilege specialist (harness `.opencode/agents/<id>.md` or roster `.agents/subagents/<id>.ts` with non-overlapping `owns`), validates discovery/roster, returns a terse dispatch brief. `research`/`fetch` are read-only harness helpers outside the roster.
- `qa-verifier` agent: owns `tests/**`, `e2e/**`, `.agents/reports/**`; runs gates, publishes `.agents/reports/qa-report.md`, reports defects back to the orchestrator.

## Self-learning memory

- `.agents/memory/project-profile.md` — shared stack, commands, directories, ports, non-secret test accounts, domain rules.
- `.agents/memory/<agent-id>.md` — append-only timestamped lessons (`- YYYY-MM-DD: lesson`). No secrets, no task status.
- Briefs embed at most the last 40 lines / 4000 chars of each file; keep lessons concise.
- See `.agents/memory/README.md` and `.agents/memory/_template.md`.

## Checkpoints & state

- `.agents/state/status.json` — `{ updatedAt, agents: { <id>: pending|running|completed|blocked }, sessions: { <id>: { sessionID, state, checkpoint, updatedAt, note } } }`. Missing file is tolerated (defaults to pending).
- `.agents/state/checkpoints/<agent-id>.md` — per-agent source of truth (template + protocol in `.agents/state/checkpoints/README.md`).
- `.agents/state/checkpoints/orchestrator.md` — narrative memory: Objective, Current state, Sessions, Gates & evidence, Decisions, Next moves, Blockers, Updated.

## Project pruning

Run between waves when no agents are active:

```bash
node .agents/tools/agents-prune.mjs                              # dry-run (default)
node .agents/tools/agents-prune.mjs --apply                      # prune completed state older than 30d
node .agents/tools/agents-prune.mjs --reports --apply            # opt-in: archive old reports
node .agents/tools/agents-prune.mjs --worktrees --apply --base main
node .agents/tools/agents-prune.mjs --restore <archive-id> --apply
node .agents/tools/agents-prune.mjs --purge-archive --apply --force --older-than 90d
```

- **Archives:** `.agents/state/archive/<UTC-timestamp>/manifest.json` records paths, sizes, sha256,
  reasons, removed sessions and the original `status.json` backup. Completed-agent checkpoints (or
  orphan checkpoints older than cutoff) older than cutoff or larger than `--max-checkpoint-size`
  (`1MB` default) are replaced by a compact stub with agent, final status, sessionID, archive path,
  sha256, original size and restore command. `orchestrator.md` archives only when all agents are
  completed and it is old enough. Only old `completed`/`lost` sessions are removed from `status.json`
  with an atomic rewrite preserving every other field and session.
- **Reports (opt-in):** old `.agents/reports/**` files (excluding `README.md` and `logs/**`) are
  archived and replaced by `<file>.archived` pointer stubs (hash/archive path).
- **Worktrees (opt-in):** `git worktree prune` clears missing/prunable metadata; old linked worktrees
  are removed with `git worktree remove` (no `--force`) only when clean, merged into the base ref and
  not main/current/locked. Branch refs are never deleted.
- **Safety:** dry-run is default (no lock/writes, exit 0 even when apply would refuse, printing
  `would refuse (exit 2): ...`). Apply takes `.agents/state/.prune.lock` (stale after 15 min/dead
  same-host pid; break only with `--force`), re-checks the guard, verifies hashes and aborts if a
  source changed since classification. Active/pending/blocked/unknown agents and active-ish sessions
  refuse with exit `2`; stale records older than cutoff still refuse unless `--force` and are never
  removed. Never touched: memory, contracts, subagents/roster, skills, tools, README/template files,
  `AGENTS.md`, docs, source/tests/config, `package.json`, `.env*`, `reports/logs/**`, git
  history/branches, main/current worktree; symlinks are skipped.
- **Restore:** `--restore <archive-id> --apply` verifies manifest hashes, replaces matching archive
  stubs, reinserts removed sessions only when absent, and refuses newer/conflicting targets unless
  `--force`. Exit codes: `0` success/dry-run/clean/help; `1` usage/config/partial failure (manifest
  path printed); `2` safety refusal. Default archives are kept forever; `--purge-archive` requires
  `--apply --force --older-than <dur>`.

## Requirements

- Node.js >= 20 (for `setup.mjs` and `agents-learn.ts` via `tsx`)
- `tsx` to run the TypeScript engine (`npm i -D tsx` or use the project's existing toolchain)
- OpenCode for harness agents/skills (`opencode api get /api/agent -H "x-opencode-directory: $(pwd)"` to verify discovery)
- Optional: the standalone kit (`agents-kit`) ships the same engine + templates for installing into projects without this repo.
