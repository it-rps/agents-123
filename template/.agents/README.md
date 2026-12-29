# `.agents/` — Portable Subagent Orchestration Framework

Roster-as-code orchestration for OpenCode projects: exclusive file ownership,
verification-gated waves, cold-start checkpoints, and self-learning memory.
Installed into **{{PROJECT_NAME}}** by `npm run agents:setup`.

## Layout

```
.agents/
  subagents/
    types.ts        generic types + defineSubagent / defineProject
    orchestrator.ts generic engine (plan, spawn preflight gate, resume briefs, state, validation, memory excerpts)
    index.ts        barrel exports
    setup.mjs       installer: copy this framework into any project
    project.ts      THIS project's config: name, orchestrator meta, roster, waves, contract/state paths
    <agent-id>.ts   one definition per roster agent
  contracts/        normative contract(s) (default ui-contract.md)
  memory/           self-learning: project-profile.md + <agent-id>.md lessons (append-only)
  tools/            context-usage.mjs (context window + --assets), agents-learn.ts, agents-prune.mjs, agents-leak-check.mjs
  leak-guard.example.json  copy to git-ignored leak-guard.json for local leak-check rules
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
  skills/agents-123/SKILL.md   OpenCode skill (trigger `123` / `@agents-123` = orchestrator whole session)
```

## Setup into another project

```bash
node .agents/subagents/setup.mjs --target ../other --name "My App"
# or, from an installed project / standalone kit:
npm run agents:setup -- --target ../other --name "My App"
```

Flags: `--target <dir>` (required), `--name "<Project Name>"` (default: target folder basename), `--force` (overwrite existing files), `--dry-run` (list actions, write nothing), `--help`.

The installer copies the generic engine, starter `project.ts` + agents (`lead-writer` (effort high), `qa-verifier` (medium), `hr` (medium)), tools (`context-usage.mjs`, `agents-learn.ts`, `agents-prune.mjs`, `agents-leak-check.mjs`), `leak-guard.example.json`, memory/state/checkpoint templates, sanitized `.opencode/agents/{hr,research,fetch}.md` and the `agents-123` skill (send `123` or `@agents-123` to act as orchestrator for the whole session), patches `package.json` scripts (`agents:plan`, `agents:resume`, `agents:spawn`, `agents:context`, `agents:learn`, `agents:prune`, `agents:leak-check`, `agents:setup`), appends `.gitignore` entries (including `.agents/state/archive/`, `.agents/state/.prune.lock` and `.agents/leak-guard.json`), scans the target (`package.json`, common folders) into `.agents/memory/project-profile.md`, and runs `agents:plan` when `tsx` is available. It never edits the target's `AGENTS.md` — paste `.agents/AGENTS.snippet.md` yourself. Setup **never installs git hooks**; leak-check hooks are opt-in via `agents:leak-check --install-hooks`. The prune and leak-check tools are plain Node ESM and work standalone (no `package.json` required) via `node .agents/tools/<tool>.mjs`.

## Customize `project.ts`

`project.ts` is the single project-specific file:

- `name`, `orchestrator.name`, `mission`, `principles`, `integrationGates`, `escalationRules`
- `roster`: import each agent definition from `./<id>.ts`
- Optional `effort: "low" | "medium" | "high"` per agent (`lead-writer` high, `qa-verifier` medium, `hr` medium in the starter); shown in `agents:plan` and `agents:resume` as a suggested default the orchestrator may adjust by task difficulty
- Optional advisory `model` override string per agent (standard: leave unset — all subagents inherit the orchestrator's model and differ only by `effort`); shown in `agents:plan`/`agents:resume` as `unset — inherits orchestrator model`; the harness must pass the actual model, the engine dispatches nothing
- `waves`: assign every agent to exactly one wave (`agent.wave` must equal the plan wave)
- `contractFile` / `stateFile` paths

Roster rules enforced by `npm run agents:plan` (`validateRoster`): unique ids, non-empty owns/outputs/verification/handoff, valid effort when set (`low`/`medium`/`high`), `dependsOn` only on strictly earlier waves, `contractDependsOn` only within the same wave, no ownership overlap (glob `/**` suffix normalized), every agent assigned to a wave.

**Pre-spawn gate (`npm run agents:spawn -- <agent-id>`):** read-only script check against the orchestrator before every roster subagent spawn. It validates the roster, rejects unknown ids, requires all hard `dependsOn` agents to be `completed`, and blocks agents that are already `completed`, `running`, `blocked`, or have an `active`/`quota_blocked` stored session (resume the stored session via `subagent({ sessionID })` instead). Exit `0` prints `SPAWN OK` + the ready brief — spawn immediately with that brief, with no agent or LLM pre-processing; exit `1` prints `SPAWN BLOCKED` with reasons — do not spawn. Never delegate this check to an agent or re-derive it.

## Daily workflow

```bash
npm run agents:plan                      # validate + print waves, effort, ownership map, live status
npm run agents:resume                    # cold-start briefs for all agents (lean memory excerpts)
npm run agents:resume -- qa-verifier     # one agent's brief (add --full for 40 lines / 4000 chars)
npm run agents:spawn -- qa-verifier      # pre-spawn gate: SPAWN OK + brief, or SPAWN BLOCKED (exit 1)
npm run agents:learn -- qa-verifier "Run db:reset before e2e."
npm run agents:context -- --all          # optional: context-window usage (warn >= 40% of window)
npm run agents:context -- --assets       # offline: largest context assets + size warnings
npm run agents:prune                     # dry-run prune report (writes nothing)
npm run agents:prune -- --apply --older-than 30d
npm run agents:leak-check                # staged scan for leaks/secrets/forbidden files (exit 1 on findings)
npm run agents:leak-check -- --range     # branch vs base before public push/PR
```

1. **Plan** — edit `project.ts` + agent definitions, run `npm run agents:plan` until `Roster validation: OK`.
2. **Dispatch (script-gated)** — before every roster subagent spawn, run `npm run agents:spawn -- <agent-id>`. On exit 0 (`SPAWN OK`) spawn immediately with the printed brief — no agent pre-processing or repeated readiness check. On exit 1 (`SPAWN BLOCKED`) do not spawn; clear the printed blockers (or resume the stored session via `subagent({ sessionID })`). Hand each subagent the brief with explicit scope, ownership and verification, and record `sessionID`s in `.agents/state/status.json` and your checkpoint.
3. **Verify** — run the wave exit gates yourself; route failures to the owning agent and re-run.
4. **Learn** — at task completion, record durable lessons with `npm run agents:learn -- <id> "<lesson>"` and update `memory/project-profile.md` when stack/commands change.
5. **Recover** — after compaction/restart read `status.json` + checkpoints + memory, then resume stored sessions first via `subagent({ sessionID })`.

## Ownership & waves

- Each path has at most one writer (`owns`); everything else is read-only. Use `mustNotTouch` to call out shared core files explicitly.
- Hard dependencies (`dependsOn`) must point to earlier waves; same-wave interface dependencies use `contractDependsOn` against the frozen contract.
- **Helpers (any subagent):** any subagent — roster specialist or lead writer — may spawn bounded helper subagents (`agent: "general"`) via `subagent` when it keeps its own context lean; helpers must NOT spawn further subagents. Each helper brief states narrow scope (read vs edit paths), exact deliverable, report format, do-not-touch paths, and "no subagents". Helper edit paths extend the parent's exclusive ownership with no overlap against other owners; never two helpers editing the same file concurrently; the parent integrates, verifies, and records helper sessionIDs/notes in its checkpoint/report. Skip helpers for one-line edits. Resume briefs inject this policy (`HELPER_POLICY` in `.agents/subagents/types.ts`) into every agent's brief.
- On-demand roles (e.g. `hr`) sit in their own later wave and are dispatched whenever needed — they are not gated by delivery waves.
- `hr` agent: audits existing agents (roster, `.opencode/agents/`, built-ins), recommends an existing fit or creates the leanest least-privilege specialist (harness `.opencode/agents/<id>.md` or roster `.agents/subagents/<id>.ts` with non-overlapping `owns`), validates discovery/roster, returns a terse dispatch brief. `research`/`fetch` are read-only harness helpers outside the roster.
- `qa-verifier` agent: owns `tests/**`, `e2e/**`, `.agents/reports/**`; runs gates, publishes `.agents/reports/qa-report.md`, reports defects back to the orchestrator.

## Self-learning memory

- `.agents/memory/project-profile.md` — shared stack, commands, directories, ports, non-secret test accounts, domain rules.
- `.agents/memory/<agent-id>.md` — append-only timestamped lessons (`- YYYY-MM-DD: lesson`). No secrets, no task status.
- Briefs embed at most the last 20 lines / 2000 chars of each file by default (lean); `agents:resume -- <id> --full` restores 40 lines / 4000 chars. Keep files terse; disk stays authoritative.
- See `.agents/memory/README.md` and `.agents/memory/_template.md`.

## Checkpoints & state

- `.agents/state/status.json` — `{ updatedAt, agents: { <id>: pending|running|completed|blocked }, sessions: { <id>: { sessionID, state, checkpoint, updatedAt, note } } }`. Missing file is tolerated (defaults to pending).
- `.agents/state/checkpoints/<agent-id>.md` — per-agent source of truth (template + protocol in `.agents/state/checkpoints/README.md`).
- `.agents/state/checkpoints/orchestrator.md` — narrative memory: Objective, Current state, Sessions, Gates & evidence, Decisions, Next moves, Blockers, Updated.
- **Compact context:** delegate broad audits / big-file reads to `explore`/helpers; full evidence goes to the checkpoint, replies stay terse (≤ ~15 lines); checkpoint before long gates and at context thresholds (≥ 40% of `window.limit` for every model size or ≤ 20k headroom).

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
- **Worktrees (opt-in):** `git worktree prune` runs only when stale metadata candidates were planned;
  old linked worktrees are removed with `git worktree remove` (no `--force`) only when clean, merged
  into the base ref and not main/current/locked. Branch refs are never deleted.
- **Safety:** dry-run is default (no lock/writes, exit 0 even when apply would refuse, printing
  `would refuse (exit 2): ...`). Apply takes `.agents/state/.prune.lock` (stale after 15 min/dead
  same-host pid; break only with `--force`), re-checks the guard, verifies hashes and aborts if a
  source changed since classification. Active/pending/blocked/unknown agents and active-ish sessions
  refuse with exit `2`; stale records older than cutoff still refuse unless `--force` and are never
  removed. Never touched: memory, contracts, subagents/roster, skills, tools, README/template files,
  `AGENTS.md`, docs, source/tests/config, `package.json`, `.env*`, `reports/logs/**`, git
  history/branches, main/current worktree; symlinks are skipped.
- **Restore:** `--restore <archive-id> --apply` verifies manifest hashes, replaces matching archive
  stubs, reinserts removed sessions (skips identical records; refuses conflicting sessions/targets
  unless `--force`), and never overwrites newer files without `--force`. Exit codes: `0`
  success/dry-run/clean/help; `1` usage/config/partial failure (manifest path printed); `2` safety
  refusal. Default archives are kept forever; `--purge-archive` requires
  `--apply --force --older-than <dur>`.

## Effort allocation

The orchestrator keeps planning, decisions, contract edits, review and gates (highest reasoning) and delegates bounded slices; it chooses/records the effort level in each dispatch brief (definitions may carry a suggested `effort` default).

- **low** — read-only exploration/lookup, mechanical edits, formatting, rote renames; send a narrow brief with a strict output format.
- **medium** — bounded implementation/tests/docs against the frozen contract.
- **high** — ambiguous/cross-cutting design, security/correctness-critical work, tricky debugging, defect triage or integration review.
- Escalate when blocked/ambiguous/contradictory; drop to low for mechanical follow-up. If the harness lacks effort control, emulate it via scope, brief detail and checkpoint depth. Never use high effort for trivial reads; never use low effort for contract/security decisions.

## Model metadata

**Standard policy: every subagent uses the orchestrator's model — dispatch every subagent with that same model, or leave `model` unset so it inherits the orchestrator's model. Subagents differ only by `effort` (low/medium/high), which is the differentiation lever.** `model` is advisory documentation only and exists only for an explicit, deliberate override if ever truly needed. The engine only validates a non-empty string and prints `Model: <model>` or `Model: unset — inherits orchestrator model` in `agents:plan`/`agents:resume`; it never changes runtime dispatch — the harness must pass the actual model. If a deliberate override is chosen, record it and the rationale in the dispatch brief.

## Public repo leak guard (`agents:leak-check`)

Run before public commits/pushes/PRs (or add local opt-in hooks with `--install-hooks`). Modes: `--staged` (default), `--range [<rev>]` with optional `--base <ref>` (default `origin/HEAD` → `origin/main` → `main`; scans `merge-base(base,HEAD)..HEAD` added lines + committed paths), `--all` (tracked text files; skips binary and >1MB). Flags: `--project <dir>`, `--config <path>` (default optional `.agents/leak-guard.json`, example in `.agents/leak-guard.example.json`), `--json`, `-h/--help`.

Config `{ terms?: string[], patterns?: string[], allow?: string[] }`: `terms` case-insensitive literals, `patterns` case-insensitive RegExp (invalid regex/malformed JSON or schema exits 2), `allow` globs/prefixes skip changed paths and override forbidden-file matches; the config path itself is forbidden in diffs. Built-in rules: `private-path` (home paths), `secret-private-key` (PEM private-key headers), `secret-token` (GitHub/AWS/Slack tokens, JWTs, Bearer headers), and `forbidden-file` (`.env`/`.env.*` except `.env.example`/`.env.sample`/`.env.template`, `*.pem`/`*.key`/`*.p12`/`*.pfx`, `.agents/leak-guard.json`, `.agents/state/archive/**`, `.agents/state/.prune.lock`, `.agents/state/status.json`, checkpoints and memory files except `README.md`/`_template.md`).

Built-in secret/path findings and `config-term`/`config-pattern` matches are fully redacted in every report (`[redacted:<rule>]`). Exit codes: `0` clean, `1` findings, `2` usage/config/git error. `--install-hooks` writes executable `.git/hooks/pre-commit` (`--staged`) and `pre-push` (`--range`) that invoke the tool by its path relative to the repo root (or an absolute path when outside it) with an explicit `--project`; idempotent with the `# agents-123 leak-check` marker and refuses (exit 2) to overwrite foreign hooks. Hooks are opt-in and never installed by setup.

## Token & context optimization

- Delegate broad reads/searches to `explore` helpers with exact `file:line` + short excerpts; keep narrow briefs with only the needed contract section, ownership and gates.
- Cap shell output (`head`/`tail`), use targeted reads (`rg`, `read` offset/limit), batch independent calls, and avoid re-reading unchanged files or re-running unchanged gates.
- Keep checkpoints as external memory (paths, exact commands, pass/fail + short excerpts/hashes — never raw logs/large diffs/whole files); request terse subagent reports (≤ 15 lines) with full evidence on disk, updated at milestones/wave boundaries.
- Prune old completed state between waves (`npm run agents:prune -- --apply`); audit prompt assets offline with `agents:context -- --assets` (largest files with byte + estimated token sizes; warnings when contract > 40KB, checkpoint > 20KB, memory > 8KB, report > 50KB, status > 32KB; archive totals reported separately without mutation).
- Compact only at planned wave boundaries — not mid-task from loading big outputs. Shorter resume briefs are the default (20 lines / 2000 chars per memory file; `--full` restores 40 / 4000).
- Context warning threshold: **primary rule is `>= 40%` of `window.limit` for every model size — never a fixed token count** (e.g. 1M window warns at 400,000; 512k at 204,800; 256k at 102,400). A `<= 20k` headroom-to-compaction guard is only an additional late safety net. On warning, update the checkpoint and split/handoff remaining work.

## Requirements

- Node.js >= 20 (for `setup.mjs` and `agents-learn.ts` via `tsx`)
- `tsx` to run the TypeScript engine (`npm i -D tsx` or use the project's existing toolchain)
- OpenCode for harness agents/skills (`opencode api get /api/agent -H "x-opencode-directory: $(pwd)"` to verify discovery)
- Optional: the standalone kit (`agents-123`) ships the same engine + templates for installing into projects without this repo.
