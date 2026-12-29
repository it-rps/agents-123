# agents-123

Portable, zero-dependency subagent orchestration kit for OpenCode projects.
Drop it into any repo to get:

- **Roster as code** — `.agents/subagents/project.ts` + one `defineSubagent` file per agent, validated by `npm run agents:plan`.
- **Waves + ownership** — exclusive write paths, dependencies, and exit gates between waves.
- **Pre-spawn gate** — `npm run agents:spawn -- <id>` checks the orchestrator roster/deps/state and prints `SPAWN OK` + the brief (or `SPAWN BLOCKED`); on OK, spawn immediately.
- **Helpers** — any subagent may spawn bounded helper subagents with narrow briefs and non-overlapping edit scope.
- **Checkpoints + resume** — durable progress in `.agents/state/`, cold-start briefs via `npm run agents:resume [-- <id>]`.
- **Self-learning memory** — shared profile + append-only per-agent lessons via `npm run agents:learn -- <id> "<lesson>"`.
- **Project pruning** — `npm run agents:prune` (dry-run default; `--apply` archives old completed state).
- **Leak guard** — `npm run agents:leak-check` for staged/range/all scans before public commits and PRs.
- **Effort & context** — optional `effort` metadata, same model for all subagents, and context warnings at 40% of the window.

## Requirements

- Node.js **>= 20**
- `tsx` in the target project (setup installs it automatically; skip with `--skip-install`)
- Optional: OpenCode for harness agents and the `agents-123` skill

## Quickstart

Run inside the target project:

```bash
# npm <= 11
npx github:it-rps/agents-123

# npm >= 12 blocks git dependencies by default
npx --allow-git=all github:it-rps/agents-123

# target another directory / choose a project name
npx --allow-git=all github:it-rps/agents-123 --target ../my-app --name "My App"
```

From a local clone: `node subagents/setup.mjs --target ../my-app --name "My App"`.
Global command after `npm link`: `agents-123-setup --target ../my-app`.

Setup copies `.agents/` + `.opencode/`, adds `package.json` scripts and `.gitignore` entries, installs `tsx`, and runs `agents:plan`. It never edits your `AGENTS.md` — paste `.agents/AGENTS.snippet.md` yourself.

Options: `--target <dir>`, `--name "<name>"`, `--force`, `--dry-run`, `--skip-install`, `--help`.

After setup:

1. Paste `.agents/AGENTS.snippet.md` into `AGENTS.md`.
2. Edit `.agents/subagents/project.ts` and `.agents/memory/project-profile.md`.
3. Run `npm run agents:plan` → `Roster validation: OK`.

## Daily commands

```bash
npm run agents:plan                     # validate roster + print waves/ownership/status
npm run agents:resume                   # cold-start briefs (add -- <id> for one agent)
npm run agents:spawn -- <agent-id>      # pre-spawn gate: SPAWN OK + brief, or SPAWN BLOCKED
npm run agents:learn -- <id> "<lesson>" # append a timeless lesson
npm run agents:context -- --all         # context-window usage
npm run agents:context -- --assets      # offline asset-size audit
npm run agents:prune                    # dry-run prune report
npm run agents:prune -- --apply         # archive old completed state
npm run agents:leak-check               # staged leak scan
npm run agents:leak-check -- --range    # branch leak scan before public push/PR
npm run agents:setup -- --target ../other --name "Other"
```

## Effort, model & context

- **Effort allocation:** set optional `effort: "low" | "medium" | "high"` per agent. **low** = read-only exploration, mechanical edits, formatting; **medium** = bounded implementation/tests/docs against the frozen contract; **high** = ambiguous/cross-cutting design, security/correctness-critical work, tricky debugging or integration review. The orchestrator may adjust effort per task and records it in each dispatch brief (`agents:plan` / `agents:resume` show the suggested default).
- **Model metadata:** standard policy is that every subagent shares the same model as the orchestrator — leave optional `model` unset so it inherits the orchestrator model (`Model: unset — inherits orchestrator model`); vary only `effort` because effort is the differentiation lever. `model` is advisory documentation only: the engine never dispatches a model, the harness must pass the actual model. Set `model` only for an explicit, deliberate override and record it in the dispatch brief.
- **Helpers:** any subagent (roster specialist or lead writer) may spawn bounded helper subagents (`agent: "general"`) when it keeps its context lean; helpers never spawn further subagents, never edit the same file concurrently, and extend the parent's exclusive ownership. Resume briefs inject this policy via `HELPER_POLICY`.
- **Context & tokens:** check `npm run agents:context` at task start, wave boundaries, and before big reads/gates. Warn at **>= 40% of `window.limit` for every model size** (1M → 400k, 512k → 204.8k, 256k → 102.4k), never a fixed token count; the `<= 20k` headroom check is only a late safety net. On warning: update the checkpoint, split or hand off work. Keep briefs narrow, cap shell output, prefer targeted reads, and keep checkpoints as external memory.
- Resume briefs embed lean memory excerpts by default (20 lines / 2000 chars); add `--full` for 40 lines / 4000 chars.
- Offline audit: `npm run agents:context -- --assets` (warns for contract > 40KB, checkpoint > 20KB, memory > 8KB, report > 50KB, status > 32KB).

## Prune & leak check

```bash
node .agents/tools/agents-prune.mjs --apply          # archive old completed checkpoints/sessions
node .agents/tools/agents-prune.mjs --reports --apply
node .agents/tools/agents-prune.mjs --worktrees --apply --base main
node .agents/tools/agents-prune.mjs --restore <archive-id> --apply
node .agents/tools/agents-prune.mjs --purge-archive --apply --force --older-than 90d
node .agents/tools/agents-leak-check.mjs              # default --staged
node .agents/tools/agents-leak-check.mjs --range
node .agents/tools/agents-leak-check.mjs --all
node .agents/tools/agents-leak-check.mjs --install-hooks
```

- **Prune** is dry-run by default and only between waves. `--apply` writes a manifest + sha256 archive under `.agents/state/archive/` and replaces checkpoints with restore stubs. Active/unknown state refuses with exit `2`. Memory, contracts, roster, skills, tools, docs, and git history are never touched. `--restore` refuses conflicting files/sessions unless `--force`.
- **Leak check** scans for private terms, home paths, secrets/tokens, and sensitive files. Local config: `.agents/leak-guard.json` (git-ignored; example in `.agents/leak-guard.example.json`). Findings are redacted; exit `0` clean / `1` findings / `2` error. `--install-hooks` is opt-in (`pre-commit` + `pre-push`).
- When running tools from this kit repo itself before installation, pass `--project .` (e.g. `node template/.agents/tools/agents-leak-check.mjs --project .`).

## OpenCode skill

- Skill: `.opencode/skills/agents-123/SKILL.md` — send `123` or mention `@agents-123` to act as orchestrator for the whole session.
- Harness agents: `.opencode/agents/hr.md`, `research.md`, `fetch.md`.
- More details: `.agents/README.md` (installed framework guide).
