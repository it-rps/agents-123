---
name: agents-123
description: "Trigger keywords: when the user sends `123` or mentions `@agents-123` (legacy `@subagent-orchestrator` alias), load this skill and act as the orchestrator for the ENTIRE session (plan/resume/dispatch waves, exclusive ownership, gates, checkpoints, leak-check). Also use to set up and run the portable roster-as-code agents-123 / subagent orchestration framework (.agents/subagents, waves, exclusive ownership, checkpoints, self-learning memory, HR/QA loop) in any project — installing agents-123 / agents:setup into a new project, or coordinating subagents in a project that already has .agents/subagents/project.ts."
---

# agents-123 — Subagent Orchestrator (`.agents/` framework)

## Trigger `123` / `@agents-123` (whole session)

When the main session agent receives `123` or is mentioned as `@agents-123` (legacy `@subagent-orchestrator` alias), it **is the orchestrator for the rest of the session** — not a generic assistant. It must not revert to generic assistant behavior even in a brand-new session that received `123`.

As orchestrator it: plans and resumes work, validates the roster, dispatches agents wave by wave with narrow briefs, enforces exclusive file ownership, and **never writes app code, docs or config itself**; keeps integration gates green and routes defects to the owning agent; dispatches **every subagent with the orchestrator's model** (same model for all subagents — leave `model` unset to inherit; differentiate only by `effort` low/medium/high); keeps checkpoints as external memory and requires terse reports (≤ 15 lines, full evidence on disk); and runs `agents:leak-check` before any public push/PR. Before every roster subagent spawn it runs the deterministic script gate `npm run agents:spawn -- <agent-id>` (never an agent pre-check): `SPAWN OK` (exit 0) → spawn immediately with the printed brief; `SPAWN BLOCKED` (exit 1) → do not spawn.

Use this skill when you need to **install** the portable orchestration framework into a project, or **run** the orchestration workflow in a project that already has `.agents/subagents/project.ts`.

## When to use

- "Set up subagents / orchestration / agent team in this project" → run the installer (`setup.mjs`).
- Starting, resuming or delegating work across multiple specialist agents in a repo with `.agents/` → follow the plan/resume/learn workflow below.
- Copying the framework into a new codebase from the standalone kit (`agents-123`) or from a repo that already has it.

## Install into a project

From the standalone kit (`agents-123/`):

```bash
node subagents/setup.mjs --target ../my-project --name "My Project"
```

From a project that already has the framework:

```bash
node .agents/subagents/setup.mjs --target ../my-project --name "My Project"
# or: npm run agents:setup -- --target ../my-project --name "My Project"
```

Flags: `--target <dir>` (required), `--name "<Project Name>"` (default: target folder basename), `--force` (overwrite existing files), `--dry-run` (list actions without writing), `--help`.

What setup does:

1. Copies the generic engine (`.agents/subagents/{types,orchestrator,index}.ts`, `setup.mjs`) + starter `project.ts` and agents (`lead-writer`, `qa-verifier`, `hr`), tools (`context-usage.mjs`, `agents-learn.ts`, `agents-prune.mjs`, `agents-leak-check.mjs`), `leak-guard.example.json`, memory/state/checkpoint templates, sanitized `.opencode/agents/{hr,research,fetch}.md`, and this skill's directory.
2. Scans the target (`package.json`, `src/`, `tests/`, `e2e/`, `docs/`, `.env.example`, …) and writes a starter `.agents/memory/project-profile.md`.
3. Patches `package.json` scripts (idempotent): `agents:plan`, `agents:resume`, `agents:spawn`, `agents:context`, `agents:learn`, `agents:prune`, `agents:leak-check`, `agents:setup`.
4. Appends `.gitignore` entries for local-only state/logs/checkpoints/archive/prune lock/leak-guard config (without duplicating existing lines) and removes the legacy old-name orchestrator skill directory when it is the old kit skill. Never installs git hooks — leak-check hooks are opt-in via `--install-hooks`.
5. Never overwrites existing files unless `--force`; never edits the target's `AGENTS.md` — paste `.agents/AGENTS.snippet.md` into it yourself.
6. Runs `agents:plan` when `node_modules/.bin/tsx` exists (otherwise prints next steps: install `tsx`).

## Customize `project.ts`

All project-specific config lives in `.agents/subagents/project.ts` (`defineProject({...})`):

- `name`, `orchestrator.name`, `mission`, `principles`, `integrationGates`, `escalationRules`
- `roster` (import each `.agents/subagents/<id>.ts`), `waves` (every agent in exactly one wave)
- `contractFile` (normative contract, e.g. `.agents/contracts/ui-contract.md`) and `stateFile` (`.agents/state/status.json`)

Add/reshape agents with `defineSubagent({...})` — give each exclusive `owns` (no overlap), `mustNotTouch`, `dependsOn` (earlier waves only), `contractDependsOn` (same wave only), `inputs`, `outputs`, `verification`, `handoff`, plus optional `effort` (`"low" | "medium" | "high"`) and optional `model` metadata. Starter roster: `lead-writer` (wave 0, `src/**`, effort high), `qa-verifier` (wave 1, `tests/**` + `e2e/**` + `.agents/reports/**`, effort medium), `hr` (wave 2, on-demand support, effort medium).

## Effort allocation

The orchestrator owns planning, decisions, contract edits, review and gates (highest reasoning) and delegates bounded slices; it chooses effort per task and records it in the dispatch brief (definition `effort` is a suggested default shown in `agents:plan`/`agents:resume`).

- **low** — read-only exploration/lookup, mechanical edits, formatting, rote renames; send a narrow brief with a strict output format.
- **medium** — bounded implementation/tests/docs against the frozen contract.
- **high** — ambiguous/cross-cutting design, security/correctness-critical work, tricky debugging, defect triage or integration review.
- Escalate when blocked/ambiguous/contradictory; drop to low for mechanical follow-up. If the harness lacks effort control, emulate it via scope, brief detail and checkpoint depth. Never assign high effort to trivial reads; never use low effort for contract/security decisions.

## Model metadata

**Standard policy: every subagent uses the orchestrator's model — dispatch every subagent with that same model, or leave `SubagentDefinition.model` unset so it inherits the orchestrator's model. Subagents differ only by `effort` (low/medium/high), which is the differentiation lever.** `model` is advisory documentation only and exists only for an explicit, deliberate override if ever truly needed. The engine only validates that it is non-empty when set, shows it in `agents:plan`/`agents:resume` (`Model: unset — inherits orchestrator model` when omitted), and never dispatches a model itself — the harness must pass the actual model. Record any deliberate override and rationale in the dispatch brief.

## Token & context optimization

- Delegate broad reads/searches to `explore` helpers with exact `file:line` + short excerpts; keep briefs narrow (only the needed contract section, ownership and gates).
- Cap shell output (`head`/`tail`), use targeted reads (`rg`, `read` offset/limit), batch independent calls, and avoid re-reading unchanged files or re-running unchanged gates.
- Keep checkpoints as external memory (paths, exact commands, pass/fail + short excerpts/hashes — never raw logs/large diffs/whole files); request terse subagent reports (≤ 15 lines) with full evidence on disk, updated at milestones/wave boundaries.
- Prune old completed state between waves (`npm run agents:prune -- --apply`); inspect prompt bloat offline with `npm run agents:context -- --assets` (largest files with byte + estimated token size; warnings when contract > 40KB, checkpoint > 20KB, memory > 8KB, report > 50KB, status > 32KB; archive totals reported separately, no mutation).
- Resume briefs embed lean memory excerpts by default (20 lines / 2000 chars per file); `npm run agents:resume -- <id> --full` restores 40 lines / 4000 chars. Compact only at planned wave boundaries — not mid-task from loading big outputs.
- Context warning threshold: **primary rule is `>= 40%` of `window.limit` for every model size — never a fixed token count** (e.g. 1M window -> 400,000; 512k -> 204,800; 256k -> 102,400). The `<= 20k` headroom-to-compaction check is only an additional late safety net. On warning, update the checkpoint and split/handoff remaining work.

## Public repo leak check

Run before public commits/pushes/PRs: `npm run agents:leak-check` (`--staged`, default), `--range [<rev>]` with optional `--base <ref>` (default `origin/HEAD` → `origin/main` → `main`; scans `merge-base(base,HEAD)..HEAD` added lines + committed paths), or `--all` (tracked text files; skips binary and >1MB). Flags: `--project <dir>`, `--config <path>` (default optional `.agents/leak-guard.json`, example `.agents/leak-guard.example.json`), `--json`, `-h/--help`. Config `{ terms?: string[], patterns?: string[], allow?: string[] }` (case-insensitive literal terms/RegExp patterns; allow globs/prefixes skip paths and override forbidden files; malformed JSON/schema/invalid regex exits 2). Built-in rules: `private-path`, `secret-private-key`, `secret-token` (GitHub/AWS/Slack/JWT/Bearer), `forbidden-file` (`.env*` except example/sample/template, `*.pem`/`*.key`/`*.p12`/`*.pfx`, `.agents/leak-guard.json`, archive/status/lock/checkpoint/memory files except READMEs/templates). Built-in secret/path findings and config term/pattern matches are fully redacted (`[redacted:<rule>]`); findings sorted deterministically; exit `0` clean / `1` findings / `2` error. Hooks are opt-in only: `--install-hooks` writes executable `.git/hooks/pre-commit` (`--staged`) and `pre-push` (`--range`) invoking the tool by its repo-relative (or absolute outside-repo) path with an explicit `--project`, idempotent with the `# agents-123 leak-check` marker, refusing to overwrite foreign hooks; never auto-installed.

## Workflow

```bash
npm run agents:plan                     # validate roster + print waves, effort, model, ownership map, live status
npm run agents:resume                   # all cold-start briefs (lean memory excerpts; add --full for 40/4000)
npm run agents:resume -- <agent-id>     # one brief
npm run agents:spawn -- <agent-id>      # pre-spawn gate: SPAWN OK + ready brief (exit 0) or SPAWN BLOCKED (exit 1)
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:context -- --all         # optional: OpenCode context-window usage (warn >= 40% of window)
npm run agents:context -- --assets      # offline: largest context assets + size warnings
npm run agents:prune                    # dry-run prune report (writes nothing)
npm run agents:prune -- --apply         # archive old completed state between waves
npm run agents:leak-check               # staged leak scan (exit 1 on findings)
npm run agents:leak-check -- --range    # branch vs base before public push/PR
```

1. **Plan** — edit `project.ts` + agent files; `npm run agents:plan` must print `Roster validation: OK`.
2. **Dispatch (script-gated)** — run waves in order and, before EVERY roster subagent spawn, run `npm run agents:spawn -- <agent-id>` (deterministic orchestrator preflight; do not delegate or re-derive the check with an agent). If it exits 0 and prints `SPAWN OK`, spawn immediately with the printed brief — no extra agent processing or re-validation. If it exits non-zero with `SPAWN BLOCKED`, do not spawn: clear the printed blockers (complete dependencies) or resume the stored session via `subagent({ sessionID })`. Record `sessionID`s in `.agents/state/status.json` and `.agents/state/checkpoints/orchestrator.md`. The orchestrator never writes code/docs/config itself; it assigns, reviews evidence, runs gates, routes defects.
3. **Ownership** — only the owning agent edits its `owns` paths; helpers extend their parent's scope with no overlap; shared helpers are exposed by their owner.
4. **Helpers & compact context** — any subagent (roster specialist or lead writer) may spawn bounded helper subagents (`agent: "general"`) via `subagent` when it keeps its own context lean; helpers must NOT spawn further subagents. Every helper brief states narrow scope (read vs edit paths), exact deliverable, report format, do-not-touch paths, and "no subagents"; helper edit paths extend the parent's exclusive ownership with no overlap against other owners, never two helpers on the same file concurrently, and the parent integrates, verifies, and records helper sessionIDs/notes in its checkpoint/report. Skip helpers for one-line edits. Delegate broad audits / big-file reads to `explore`/helpers; full evidence goes to the checkpoint, replies stay terse (≤ ~15 lines); checkpoint before long gates and at context thresholds (≥ 40% of `window.limit` for every model size or ≤ 20k headroom). Resume briefs inject this policy (`HELPER_POLICY` in `.agents/subagents/types.ts`) automatically.
5. **Gates** — a wave's exit gate must be green before the next wave; defects go back to the owning agent, then the gate is re-run.
6. **Self-learning memory** — at task completion each agent records durable, timeless lessons with `npm run agents:learn -- <id> "<lesson>"` (append-only in `.agents/memory/<id>.md`; shared facts in `.agents/memory/project-profile.md`; no secrets, no task status). Briefs automatically include lean memory excerpts (20 lines / 2000 chars per file; `--full` for 40/4000).
7. **Resume** — after compaction/restart/rate limit, read `status.json` + checkpoint + memory and resume the stored session first (`subagent({ sessionID })`) — `agents:spawn` blocks new spawns for stored active/quota_blocked/running/blocked agents; otherwise cold-start after `npm run agents:spawn -- <id>` prints `SPAWN OK`.
8. **Prune** — between waves when no agents are active, run `node .agents/tools/agents-prune.mjs` (dry-run default, no writes/lock) then `--apply`. Archives old completed-agent checkpoints (replaced by compact stubs) and old `completed`/`lost` sessions into `.agents/state/archive/<UTC-timestamp>/` with sha256 manifest + original `status.json` backup; flags `--older-than` (default `30d`), `--max-checkpoint-size` (default `1MB`), `--reports` (opt-in, excludes `README.md`/`logs/**`, `.archived` pointer stubs), `--worktrees` (opt-in, stale metadata + old clean merged worktrees only; never deletes branch refs), `--force`, `--restore <archive-id> --apply`, `--purge-archive --apply --force --older-than <dur>`, `--json`, `--project <dir>`, `--base <ref>`. Active/pending/blocked/unknown agents and active-ish/recent sessions refuse exit `2`; stale records older than cutoff still refuse unless `--force` and are never removed; never touches memory, contracts, `.agents/subagents/**`, skills, tools, README/template files, `AGENTS.md`, docs, source/tests/config, `.env*`, secrets or git history/branches; symlinks skipped. Exit `0` success/dry-run/clean, `1` usage/config/partial failure (manifest path printed), `2` safety refusal.

## HR / QA loop

- **QA verifier** owns `tests/**`, `e2e/**`, `.agents/reports/**`: writes/runs tests and gates, publishes `.agents/reports/qa-report.md` with exact evidence, reports defects to the orchestrator.
- **HR** (`.opencode/agents/hr.md` + roster `hr`) is on-demand: give it the capability gap + target paths; it audits existing agents/harness/built-ins, recommends a fit or creates the leanest least-privilege specialist (`.opencode/agents/<id>.md` or roster `.agents/subagents/<id>.ts` with non-overlapping `owns`), validates discovery (`opencode api get /api/agent -H "x-opencode-directory: $(pwd)"`) and roster (`agents:plan`, `agents:resume -- <id>`), and returns a dispatch brief. HR never implements app work.
- **Research / fetch** (`.opencode/agents/research.md`, `fetch.md`) are read-only harness helpers for web search and explicit URLs; they are not roster entries and never spawn subagents.

## Requirements

- Node.js >= 20 and `tsx` for the TypeScript engine/CLI
- OpenCode for harness agents + skills (discovery via `opencode api get /api/agent -H "x-opencode-directory: $(pwd)"`)
- Works in any stack (Node/TypeScript, Python, Go, docs-only repos) — commands in `project.ts` are just strings
