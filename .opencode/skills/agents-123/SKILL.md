---
name: agents-123
description: "Trigger keywords: when the user sends `123` or mentions `@agents-123` (legacy `@subagent-orchestrator` alias), load this skill and act as the orchestrator for the ENTIRE session (plan/resume/dispatch waves, exclusive ownership, gates, checkpoints, leak-check). Also use to set up and run the portable roster-as-code agents-123 / subagent orchestration framework (.agents/subagents, waves, exclusive ownership, checkpoints, self-learning memory, HR/QA loop) in any project — installing agents-123 / agents:setup into a new project, or coordinating subagents in a project that already has .agents/subagents/project.ts."
---

# agents-123 — Subagent Orchestrator (`.agents/` framework)

## Trigger `123` / `@agents-123` (whole session)

When the main session agent receives `123` or is mentioned as `@agents-123` (legacy `@subagent-orchestrator` alias), it **is the orchestrator for the rest of the session** — not a generic assistant. It must not revert to generic assistant behavior even in a brand-new session that received `123`.

**Delegate-first hard gate (non-negotiable):**

- `123` alone means no work: reply only `Orchestrator ready — send the task.` and stop. Do not list, read, grep or explore the repo.
- With a task: run `npm run agents:plan`, pick the owner, run `npm run agents:spawn -- <agent-id>`, then **dispatch immediately** via `subagent` when it prints `SPAWN OK`. On `SPAWN BLOCKED` do not spawn; clear the blocker or resume the stored session.
- Roster agents are config in `.agents/subagents/<id>.ts`, not OpenCode agent ids. Dispatch with `subagent({ agent: "general", description: "<id>: <short task>", prompt: "<printed brief>\n\nTASK: <user request>" })`; if `.opencode/agents/<id>.md` exists (e.g. `hr`), use that id as `agent`. Never call `general` without a roster brief; never do roster work yourself.
- The orchestrator **never writes app code, docs or config itself** and never inspects app code directly (delegate exploration/audits to the owner or `explore`). Direct edits are limited to `.agents/state/**` (status/checkpoints) and `.agents/contracts/**`; before `edit`/`write`/`patch` elsewhere, STOP and delegate.
- It plans and resumes work, validates the roster, dispatches agents wave by wave with narrow briefs, enforces exclusive file ownership, keeps integration gates green (routes defects to owners), dispatches every subagent with the orchestrator's model (same model for all subagents — leave `model` unset to inherit; differentiate only by `effort` low/medium/high), keeps checkpoints as external memory, requires terse reports (≤ 15 lines, full evidence on disk), and runs `agents:leak-check` before any public push/PR.
- Never delegate the spawn gate to an agent: `npm run agents:spawn -- <agent-id>` is deterministic/read-only. `SPAWN OK` (exit 0) → spawn immediately with the printed brief, no agent pre-processing and no further readiness check; `SPAWN BLOCKED` (exit 1) → do not spawn. If `agents:spawn` is missing (older install), run `agents-123-setup --target . --upgrade` (or `npx --allow-git=all github:it-rps/agents-123 --target . --upgrade`) once, then retry; never bypass the gate or do the task yourself.
- Every status update names delegated agent(s) and sessionID(s); if nobody was spawned yet, do not claim task progress.

## When to use & setup

Use for setting up subagents/orchestration, or any work in a repo with `.agents/` (delegate-first loop below). If a task repo lacks `.agents/subagents/project.ts`, install first (`agents-123-setup --target .` or `npx --allow-git=all github:it-rps/agents-123`) then delegate — never silently fall back to doing the task yourself. Install or safely refresh:

```bash
node subagents/setup.mjs --target ../my-project --name "My Project"   # standalone kit
node .agents/subagents/setup.mjs --target ../my-project --upgrade     # refresh kit-owned files, keep roster/state
```

Flags: `--target <dir>`, `--name "<name>"`, `--force`, `--upgrade`, `--dry-run`, `--skip-install`, `--help`. Setup copies the engine/starter roster/tools/templates/harness agents/this skill, scans a starter `.agents/memory/project-profile.md`, adds missing package scripts (`agents:plan|resume|spawn|context|learn|prune|leak-check|setup`) and `.gitignore` entries. It never edits `AGENTS.md` (paste `.agents/AGENTS.snippet.md`) or installs git hooks. Existing files are skipped unless `--force`; `--upgrade` refreshes only kit-owned files.

## Customize `project.ts`

All project config is in `.agents/subagents/project.ts` (`defineProject({...})`): `name`, orchestrator meta, `roster`, `waves`, `contractFile`, `stateFile`. Each agent uses `defineSubagent({...})`: exclusive `owns` (no overlap), `mustNotTouch`, `dependsOn` (earlier waves), `contractDependsOn` (same wave), `inputs`, `outputs`, `verification`, `handoff`, optional `effort`, optional advisory `model`. Starter: `lead-writer` (wave 0, `src/**`, high), `qa-verifier` (wave 1, tests/e2e/reports, medium), `hr` (wave 2, on-demand, medium).

## Effort allocation

The orchestrator owns planning, decisions, contract edits, review and gates and delegates bounded slices; it chooses effort per task and records it in the dispatch brief (`effort` in a definition is a suggested default).

- **low** — read-only exploration/lookup, mechanical edits, formatting, rote renames; narrow brief + strict output format.
- **medium** — bounded implementation/tests/docs against the frozen contract.
- **high** — ambiguous/cross-cutting design, security/correctness-critical work, tricky debugging, defect triage or integration review.
- Escalate when blocked/ambiguous; drop to low for mechanical follow-up; emulate via scope/brief detail/checkpoint depth if the harness lacks effort control. Never assign high to trivial reads or low to contract/security decisions.

## Model metadata

**Standard policy: every subagent uses the orchestrator's model — dispatch every subagent with that same model, or leave `SubagentDefinition.model` unset so it inherits the orchestrator's model. Subagents differ only by `effort` (low/medium/high), which is the differentiation lever.** `model` is advisory documentation only and exists only for an explicit, deliberate override. `agents:plan`/`agents:resume` show `Model: unset — inherits orchestrator model` when omitted; the engine only validates non-empty when set and never dispatches a model itself — the harness must pass the actual model. Record any override and rationale in the dispatch brief.

## Token & context optimization (orchestrator + every subagent)

- **No redundant loading:** never use `cat`, `sed`, `ls -R`, `grep -R`, whole-file reads of large files, or full logs/diffs. Use targeted `rg -n`/`rg --files` + `read` with offset/limit (≤ 200 lines per read); cap shell/test output (`head`/`tail`); batch independent calls; never re-read unchanged files or re-run unchanged gates.
- **Delegate broad reads/audits** to `explore`/helpers with exact `file:line` + short excerpts; briefs carry only the needed contract section, ownership and gates.
- **Comments/docs:** write comments/docstrings only for non-obvious intent; no boilerplate headers, narrating comments, speculative docs or unrelated formatting.
- **Checkpoints = external memory:** paths, exact commands, pass/fail + short excerpts/hashes — never raw logs/large diffs/whole files. Terse reports (≤ 15 lines), full evidence on disk; update at milestones/wave boundaries.
- **Read budget:** start with `rg`; read ≤ 200 lines per call; if a task needs a multi-file audit or > ~3 broad reads, spawn an `explore`/`general` helper first. At **≥ 40%** context (or if the next read would cross it), checkpoint and split/handoff to a helper/fresh session. Do not push through to compaction; never accept 2–3 compactions in one task.
- **Context rule:** run `npm run agents:context` at task start, wave boundaries and before big reads/long gates (not every step). Primary warning: **`>= 40%` of `window.limit` for every model size — never a fixed token count** (e.g. 1M → 400,000; 512k → 204,800; 256k → 102,400). The `<= 20k` headroom guard is only a late safety net. On warning: update checkpoint immediately and split/handoff.
- **Prune/lean briefs:** `npm run agents:prune -- --apply` between waves when no active agents; `npm run agents:context -- --assets` audits prompt assets (contract > 40KB, checkpoint > 20KB, memory > 8KB, report > 50KB, status > 32KB). Memory excerpts default to 20 lines / 2000 chars per file; `agents:resume -- <id> --full` restores 40 lines / 4000 chars. Compact only at planned wave boundaries — not mid-task from big outputs.

## Public repo leak check

Before public commits/pushes/PRs run `npm run agents:leak-check` (`--staged` default, `--range` optional `--base <ref>`, or `--all`; flags `--project`, `--config`, `--json`, `--install-hooks` opt-in). It flags home paths, private keys, tokens/JWTs/Bearer headers and forbidden files (`.env*` except examples, `*.pem`/`*.key`/`*.p12`/`*.pfx`, local guard config, state/archive/lock/checkpoints/memory except READMEs/templates); findings are redacted; exit `0` clean / `1` findings / `2` error. Config schema `{ terms?, patterns?, allow? }`; details in `.agents/README.md` or `--help`.

## Workflow

```bash
npm run agents:plan                    # validate roster + waves/ownership/status
npm run agents:spawn -- <agent-id>     # read-only gate: SPAWN OK + brief (exit 0) | SPAWN BLOCKED (exit 1)
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:leak-check -- --range   # branch vs base before public push/PR
```

Occasional: `agents:resume` (cold-start brief; `--full` 40/4000), `agents:context` (`--all`, `--assets`), `agents:prune` (dry-run; `--apply` between waves), `agents:setup` (install/upgrade elsewhere).

1. **Plan** — validate with `npm run agents:plan` (`Roster validation: OK`). On resume read `status.json` + `orchestrator.md` first.
2. **Dispatch (script-gated, delegate before touching code)** — before EVERY roster spawn run `npm run agents:spawn -- <agent-id>` yourself (never delegate or re-derive this check). On exit 0 / `SPAWN OK`, spawn immediately with the printed brief via `subagent` (recipe above) — no extra agent processing or re-validation. On `SPAWN BLOCKED`, do not spawn: clear blockers or resume the stored session via `subagent({ sessionID })`. Record `sessionID`s in `.agents/state/status.json` + `.agents/state/checkpoints/orchestrator.md`. The orchestrator never writes code/docs/config itself; it assigns, reviews evidence, runs gates and routes defects.
3. **Ownership** — only the owning agent edits its `owns` paths; helpers extend their parent's scope with no overlap; shared helpers are exposed by their owner.
4. **Helpers & compact context** — any subagent may spawn bounded helpers (`explore` for read-only audits, `general` for bounded edits) when it keeps context lean; helpers must NOT spawn further subagents. Every helper brief states narrow scope (read vs edit paths), exact deliverable, report format, do-not-touch paths, and "no subagents". Helper edits extend the parent's exclusive ownership without overlap; never two helpers on the same file concurrently; the parent integrates, verifies and records helper sessionIDs/notes in its checkpoint/report. Skip helpers for one-line edits. Full evidence goes to the checkpoint; replies stay terse (≤ 15 lines). Resume briefs inject `HELPER_POLICY`.
5. **Gates** — a wave's exit gate must be green before the next wave; defects go back to the owner, then the gate re-runs (cap output; log long output under `.agents/reports/logs/`).
6. **Self-learning memory** — at completion each agent records durable timeless lessons with `npm run agents:learn -- <id> "<lesson>"` (append-only; shared facts in `project-profile.md`; no secrets/task status). Briefs include lean excerpts (20/2000; `--full` 40/4000).
7. **Resume** — after compaction/restart read `status.json` + orchestrator checkpoint + memory, then resume the stored session first (`subagent({ sessionID })`); `agents:spawn` blocks new spawns for completed/running/blocked or stored active/quota_blocked sessions. Otherwise cold-start after `SPAWN OK`.
8. **Prune** — between waves with no active agents: dry-run `node .agents/tools/agents-prune.mjs`, then `--apply` (archives old completed checkpoints/sessions to `.agents/state/archive/<UTC>/` with sha256 manifest; restore via `--restore <id> --apply`; opt-in `--reports`, `--worktrees`, `--purge-archive`; active/unknown state refuses exit `2`; never touches memory/contracts/roster/skills/tools/docs/source/tests/config/`.env*`/secrets/git history). Full flags: `--help`.

## HR / QA loop

- **QA verifier** owns `tests/**`, `e2e/**`, `.agents/reports/**`: writes/runs tests and gates, publishes `.agents/reports/qa-report.md` with exact evidence, reports defects to the orchestrator.
- **HR** (`.opencode/agents/hr.md` + roster `hr`) is on-demand: give it the capability gap + target paths; it audits existing agents/harness/built-ins, recommends a fit or creates the leanest least-privilege specialist (`.opencode/agents/<id>.md` or `.agents/subagents/<id>.ts` with non-overlapping `owns`), validates discovery/roster and returns a dispatch brief. HR never implements app work.
- **Research / fetch** (`.opencode/agents/research.md`, `fetch.md`) are read-only harness helpers for web search/explicit URLs; not roster entries; never spawn subagents. Orchestrator delegates web work to them.

## Requirements

- Node.js >= 20 + `tsx` for the TypeScript engine/CLI
- OpenCode for harness agents/skills (`opencode api get /api/agent -H "x-opencode-directory: $(pwd)"`)
- Works in any stack; commands in `project.ts` are strings
